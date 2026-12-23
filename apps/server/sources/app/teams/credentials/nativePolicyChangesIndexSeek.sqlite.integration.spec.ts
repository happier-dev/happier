import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { readManagedMachinesPolicyPublicationAccountIdsInTx } from '@/app/machines/managed/managedRows';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import {
    prepareNativeCredentialPolicyChangesInTx,
    publishNativeCredentialPolicyChangesInTx,
    readNativeCredentialPolicyPublicationAccountIdsInTx,
} from './nativePolicyChanges';

const HOME_ID = `srv_${'c'.repeat(32)}`;

function isTopLevelTableSelect(sql: string, tableName: string): boolean {
    const pattern = new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:["\`]?main["\`]?\\.)?["\`]?${tableName}["\`]?(?=[\\s,;.)]|$)`,
        'i',
    );
    return pattern.test(sql);
}

function isExactBindingKeySeek(detail: string): boolean {
    return /SEARCH\s+.*SessionTeamCredentialBinding.*USING\s+(?:COVERING\s+)?INDEX\s+sqlite_autoindex_SessionTeamCredentialBinding_1\s*\(sessionId=\?/i.test(detail)
        || /SEARCH\s+.*SessionTeamCredentialBinding.*USING\s+(?:COVERING\s+)?INDEX\s+SessionTeamCredentialBinding_resourceId_sessionId_idx\s*\(resourceId=\?/i.test(detail);
}

function hasUnindexedBindingScan(details: readonly string[]): boolean {
    return details.some((detail) =>
        /\bSCAN\b/i.test(detail)
        || /\bMULTI-INDEX\s+OR\b/i.test(detail)
        || /\bSTCB_native_managed_idx\b/i.test(detail),
    );
}

function hasTableScan(details: readonly string[], tableName: string): boolean {
    const pattern = new RegExp(`\\bSCAN\\s+(?:["\`]?main["\`]?\\.)?["\`]?${tableName}["\`]?(?=[\\s,;.)]|$)`, 'i');
    return details.some((detail) => pattern.test(detail));
}

function hasOrInWhere(sql: string): boolean {
    const whereIdx = sql.search(/\bWHERE\b/i);
    if (whereIdx < 0) return false;
    return /\bOR\b/i.test(sql.slice(whereIdx));
}

/** Exact pre-rewrite canonical Account-scope OR specification for parity checks. */
async function readCanonicalReferenceAccountIdsInTx(tx: Tx, accountId: string): Promise<string[]> {
    const rows = await tx.sessionTeamCredentialBinding.findMany({
        where: {
            OR: [
                { session: { accountId } },
                { resource: { custodianAccountId: accountId } },
            ],
            nativeManagedId: { not: null },
        },
        select: { nativeManagedId: true },
    });
    const managedIds = [...new Set(rows.map((row) => row.nativeManagedId).filter((id): id is string => id !== null))];
    const machines = [];
    for (const ids of portableQueryChunks({ values: managedIds, bindingsPerValue: 1 })) {
        machines.push(...await tx.managedMachine.findMany({ where: { id: { in: [...ids] } } }));
    }
    return readManagedMachinesPolicyPublicationAccountIdsInTx(tx, machines);
}

describe('Native credential policy Account-scope index seeks, collation isolation, and chunking parity (SQLite)', () => {
    let sqlite: LightSqliteHarness | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;
    let restoreConnectSpy: (() => void) | undefined;

    async function capture<T>(fn: () => Promise<T>): Promise<Readonly<{ result: T; statements: readonly DriverStatement[] }>> {
        captured.length = 0;
        captureActive = true;
        try {
            const result = await fn();
            return { result, statements: [...captured] };
        } finally {
            captureActive = false;
        }
    }

    beforeAll(async () => {
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        const connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string; args: readonly unknown[] }) => {
                    if (captureActive) captured.push({ query: q.sql, params: [...q.args] });
                };
                const origQueryRaw = adapter.queryRaw.bind(adapter);
                adapter.queryRaw = async (q) => {
                    const res = await origQueryRaw(q);
                    record(q);
                    return res;
                };
                const origStartTx = adapter.startTransaction.bind(adapter);
                adapter.startTransaction = async (isolationLevel) => {
                    const tx = await origStartTx(isolationLevel);
                    const origTxQueryRaw = tx.queryRaw.bind(tx);
                    tx.queryRaw = async (q) => {
                        const res = await origTxQueryRaw(q);
                        record(q);
                        return res;
                    };
                    return tx;
                };
                return adapter;
            });
        restoreConnectSpy = () => connectSpy.mockRestore();

        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-native-policy-idx-sqlite-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
            },
        });
    }, 600_000);

    afterAll(async () => {
        try {
            await sqlite?.close();
        } finally {
            restoreConnectSpy?.();
        }
    });

    it('seeks Session/Resource binding indexes pre- and post-ANALYZE, preserves mixed-case/punctuation ID isolation, and publishes exact policy changes', async () => {
        const suffix = randomUUID().slice(0, 8);
        const targetAccount = await db.account.create({
            data: { id: `Acc.Policy_Case-A.${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const caseVariantAccount = await db.account.create({
            data: { id: `acc.policy_case-a.${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const emptyAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const foreignAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const sessionManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const overlapManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const caseVariantCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const unrelatedManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });

        const team = await db.team.create({ data: { name: 'Native Policy Team' }, select: { id: true } });

        const targetSession = await db.session.create({
            data: {
                id: `Sess.Policy_Case-A.${suffix}`,
                accountId: targetAccount.id,
                tag: `np-target-${suffix}`,
                encryptionMode: 'plain',
                metadata: '{}',
            },
            select: { id: true },
        });
        const caseVariantSession = await db.session.create({
            data: {
                id: `sess.policy_case-a.${suffix}`,
                accountId: caseVariantAccount.id,
                tag: `np-casevar-${suffix}`,
                encryptionMode: 'plain',
                metadata: '{}',
            },
            select: { id: true },
        });
        const foreignSession = await db.session.create({
            data: { accountId: foreignAccount.id, tag: `np-foreign-${suffix}`, encryptionMode: 'plain', metadata: '{}' },
            select: { id: true },
        });

        const targetResource = await db.teamCredentialResource.create({
            data: {
                id: `Res:Policy_Case-A.${suffix}`,
                teamId: team.id,
                custodianAccountId: targetAccount.id,
                displayName: 'Target Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });
        const caseVariantResource = await db.teamCredentialResource.create({
            data: {
                id: `res:policy_case-a.${suffix}`,
                teamId: team.id,
                custodianAccountId: caseVariantAccount.id,
                displayName: 'Case Variant Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });
        const foreignResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: foreignAccount.id,
                displayName: 'Foreign Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });

        const createManaged = (custodianAccountId: string) => db.managedMachine.create({
            data: {
                homeId: HOME_ID,
                custodianAccountId,
                admittedActionRequestId: `req-${randomUUID()}`,
                admittedInput: {},
                launch: {},
                retention: {},
                wakeOnAcceptedMessage: false,
            },
            select: { id: true },
        });
        const managedBySession = await createManaged(sessionManagedCustodian.id);
        const managedByResource = await createManaged(resourceManagedCustodian.id);
        const managedByOverlap = await createManaged(overlapManagedCustodian.id);
        const managedByCaseVariant = await createManaged(caseVariantCustodian.id);
        const unrelatedManaged = await createManaged(unrelatedManagedCustodian.id);

        // Seed 120 unrelated native-managed bindings across the Home so a table or STCB_native_managed_idx scan is unambiguous.
        const unrelatedSessions = Array.from({ length: 120 }, (_, i) => ({
            id: `np-unrelated-sess-${i}-${suffix}`,
            accountId: foreignAccount.id,
            tag: `np-unrelated-${i}-${suffix}`,
            encryptionMode: 'plain' as const,
            metadata: '{}',
        }));
        for (const chunk of portableQueryChunks({ values: unrelatedSessions, bindingsPerValue: 5 })) {
            await db.session.createMany({ data: [...chunk] });
        }

        const bindingRows = [
            // Match via session.accountId === targetAccount.id (foreign resource)
            {
                sessionId: targetSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([1, 0]),
                resourceId: foreignResource.id,
                resourceRevision: 1,
                nativeManagedId: managedBySession.id,
            },
            // Match via resource.custodianAccountId === targetAccount.id (foreign session)
            {
                sessionId: foreignSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([2, 0]),
                resourceId: targetResource.id,
                resourceRevision: 1,
                nativeManagedId: managedByResource.id,
            },
            // Match via BOTH session.accountId and resource.custodianAccountId (deduplication parity)
            {
                sessionId: targetSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([3, 0]),
                resourceId: targetResource.id,
                resourceRevision: 1,
                nativeManagedId: managedByOverlap.id,
            },
            // Non-native binding on target session (nativeManagedId = null) must be ignored
            {
                sessionId: targetSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([4, 0]),
                resourceId: targetResource.id,
                resourceRevision: 1,
                nativeManagedId: null,
            },
            // Case-variant Account binding must remain strictly isolated under binary ID collation
            {
                sessionId: caseVariantSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([5, 0]),
                resourceId: caseVariantResource.id,
                resourceRevision: 1,
                nativeManagedId: managedByCaseVariant.id,
            },
            ...unrelatedSessions.map((session, i) => ({
                sessionId: session.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([10, i & 0xff, (i >> 8) & 0xff]),
                resourceId: foreignResource.id,
                resourceRevision: 1,
                nativeManagedId: unrelatedManaged.id,
            })),
        ];
        for (const chunk of portableQueryChunks({ values: bindingRows, bindingsPerValue: 6 })) {
            await db.sessionTeamCredentialBinding.createMany({ data: [...chunk] });
        }

        const expectedTargetAccountIds = [
            sessionManagedCustodian.id,
            resourceManagedCustodian.id,
            overlapManagedCustodian.id,
        ].sort();

        const assertIndexedPlan = async (phase: string, statements: readonly DriverStatement[], expectedBindingSelects: number) => {
            const bindingSelects = statements.filter((stmt) => isTopLevelTableSelect(stmt.query, 'SessionTeamCredentialBinding'));
            expect(bindingSelects.length, `${phase}: expected ${expectedBindingSelects} SessionTeamCredentialBinding SELECTs`).toBe(expectedBindingSelects);
            for (const stmt of bindingSelects) {
                expect(hasOrInWhere(stmt.query), `${phase}: unexpected OR in binding WHERE:\n${stmt.query}`).toBe(false);
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map((row) => row.detail);
                const badScan = hasUnindexedBindingScan(details);
                const exactSeek = details.some(isExactBindingKeySeek);
                expect(
                    !badScan && exactSeek,
                    `${phase}: expected exact (sessionId=?) or (resourceId=?) seek without SCAN/OR/STCB_native_managed_idx:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
                ).toBe(true);
            }

            for (const stmt of statements.filter((s) => isTopLevelTableSelect(s.query, 'Session'))) {
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                expect(
                    hasTableScan(planRows.map((r) => r.detail), 'Session'),
                    `${phase}: unexpected SCAN Session:\n${stmt.query}`,
                ).toBe(false);
            }
            for (const stmt of statements.filter((s) => isTopLevelTableSelect(s.query, 'TeamCredentialResource'))) {
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                expect(
                    hasTableScan(planRows.map((r) => r.detail), 'TeamCredentialResource'),
                    `${phase}: unexpected SCAN TeamCredentialResource:\n${stmt.query}`,
                ).toBe(false);
            }
        };

        const runPlanSuite = async (phase: string) => {
            // 1. Empty Account (0 sessions, 0 custodian resources): must touch SessionTeamCredentialBinding 0 times.
            const emptyRun = await capture(() => inTx((tx) =>
                readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: emptyAccount.id }),
            ));
            expect(emptyRun.result).toEqual([]);
            const emptyBindingSelects = emptyRun.statements.filter((stmt) =>
                isTopLevelTableSelect(stmt.query, 'SessionTeamCredentialBinding'),
            );
            expect(
                emptyBindingSelects.length,
                `${phase}: empty Account must execute 0 SessionTeamCredentialBinding SELECTs`,
            ).toBe(0);

            // 2. Mixed-case/punctuation Account with session + custodian-resource + overlap bindings: exact canonical parity + index seeks.
            const targetRun = await capture(() => inTx((tx) =>
                readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: targetAccount.id }),
            ));
            const canonicalTarget = await inTx((tx) => readCanonicalReferenceAccountIdsInTx(tx, targetAccount.id));
            expect([...targetRun.result].sort()).toEqual(expectedTargetAccountIds);
            expect([...targetRun.result].sort()).toEqual([...canonicalTarget].sort());
            await assertIndexedPlan(phase, targetRun.statements, 2);

            // 3. Lowercase collation-control Account: strict binary ID isolation, zero cross-case leakage.
            const caseVarRun = await capture(() => inTx((tx) =>
                readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: caseVariantAccount.id }),
            ));
            const canonicalCaseVar = await inTx((tx) => readCanonicalReferenceAccountIdsInTx(tx, caseVariantAccount.id));
            expect([...caseVarRun.result].sort()).toEqual([caseVariantCustodian.id]);
            expect([...caseVarRun.result].sort()).toEqual([...canonicalCaseVar].sort());
            await assertIndexedPlan(phase, caseVarRun.statements, 2);

            // 4. Controls: direct sessionIds and resourceIds scopes remain exact and indexed.
            const bySession = await inTx((tx) =>
                readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { sessionIds: [targetSession.id] }),
            );
            expect([...bySession].sort()).toEqual([sessionManagedCustodian.id, overlapManagedCustodian.id].sort());

            const byResource = await inTx((tx) =>
                readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { resourceIds: [targetResource.id] }),
            );
            expect([...byResource].sort()).toEqual([resourceManagedCustodian.id, overlapManagedCustodian.id].sort());
        };

        await runPlanSuite('pre-ANALYZE');
        await db.$executeRawUnsafe('ANALYZE');
        await runPlanSuite('post-ANALYZE');

        // 5. End-to-end prepare/publish path persists AccountChange rows for exact affected custodians only.
        const publishRun = await capture(() => inTx(async (tx) => {
            const publish = await prepareNativeCredentialPolicyChangesInTx(tx, { accountId: targetAccount.id });
            await publish();
        }));
        await assertIndexedPlan('publish-post-ANALYZE', publishRun.statements, 2);

        const publishedChanges = await db.accountChange.findMany({
            where: {
                kind: 'account',
                entityId: {
                    in: [
                        managedBySession.id,
                        managedByResource.id,
                        managedByOverlap.id,
                        managedByCaseVariant.id,
                        unrelatedManaged.id,
                    ],
                },
            },
            select: { accountId: true, entityId: true },
        });
        expect(
            publishedChanges.map((row) => `${row.accountId}:${row.entityId}`).sort(),
        ).toEqual([
            `${sessionManagedCustodian.id}:${managedBySession.id}`,
            `${resourceManagedCustodian.id}:${managedByResource.id}`,
            `${overlapManagedCustodian.id}:${managedByOverlap.id}`,
        ].sort());

        // Publishing for an empty Account touches 0 bindings and writes 0 AccountChange rows.
        const emptyPublishRun = await capture(() => inTx((tx) =>
            publishNativeCredentialPolicyChangesInTx(tx, { accountId: emptyAccount.id }),
        ));
        expect(
            emptyPublishRun.statements.filter((s) => isTopLevelTableSelect(s.query, 'SessionTeamCredentialBinding')).length,
        ).toBe(0);
    });

    it('chunks >950 Account Sessions across portableQueryChunks boundaries with zero duplicates, zero skips, and indexed seeks per chunk', async () => {
        const suffix = randomUUID().slice(0, 8);
        const chunkedAccount = await db.account.create({
            data: { id: `Acc.Chunked_960.${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const foreignAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk1FirstCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk1EdgeCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk2FirstCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk2LastCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceArmCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });

        const team = await db.team.create({ data: { name: 'Chunked Native Policy Team' }, select: { id: true } });
        const chunkedResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: chunkedAccount.id,
                displayName: 'Chunked Custodian Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });
        const foreignResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: foreignAccount.id,
                displayName: 'Chunked Foreign Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });
        const foreignSession = await db.session.create({
            data: { accountId: foreignAccount.id, tag: `np-chunk-foreign-${suffix}`, encryptionMode: 'plain', metadata: '{}' },
            select: { id: true },
        });

        const createManaged = (custodianAccountId: string) => db.managedMachine.create({
            data: {
                homeId: HOME_ID,
                custodianAccountId,
                admittedActionRequestId: `req-chunk-${randomUUID()}`,
                admittedInput: {},
                launch: {},
                retention: {},
                wakeOnAcceptedMessage: false,
            },
            select: { id: true },
        });
        const mChunk1First = await createManaged(chunk1FirstCustodian.id);
        const mChunk1Edge = await createManaged(chunk1EdgeCustodian.id);
        const mChunk2First = await createManaged(chunk2FirstCustodian.id);
        const mChunk2Last = await createManaged(chunk2LastCustodian.id);
        const mResourceArm = await createManaged(resourceArmCustodian.id);
        const mNoise = await createManaged(foreignAccount.id);

        // Seed 9,000 unrelated bindings across 9,000 distinct noise Sessions and 30 distinct noise
        // TeamCredentialResources so post-ANALYZE sqlite_stat1 reflects a realistic multi-tenant Home
        // where a 950-key IN(...) chunk is selective (<11% of table) and both sessionId/resourceId
        // arms deterministically choose exact index seeks over full table SCAN.
        const noiseResources = Array.from({ length: 30 }, (_, i) => ({
            id: `np-chunk-noise-res-${String(i).padStart(2, '0')}-${suffix}`,
            teamId: team.id,
            custodianAccountId: foreignAccount.id,
            displayName: `Chunk Noise Resource ${i}`,
            disclosureCeiling: 'broker_only' as const,
            sessionUsePolicy: 'personal_allowed' as const,
            sourceBindingJson: '{}',
        }));
        await db.teamCredentialResource.createMany({ data: noiseResources });

        const noiseSessions = Array.from({ length: 9_000 }, (_, i) => ({
            id: `np-chunk-noise-sess-${String(i).padStart(4, '0')}-${suffix}`,
            accountId: foreignAccount.id,
            tag: `np-chunk-noise-${i}-${suffix}`,
            encryptionMode: 'plain' as const,
            metadata: '{}',
        }));
        for (const chunk of portableQueryChunks({ values: noiseSessions, bindingsPerValue: 5 })) {
            await db.session.createMany({ data: [...chunk] });
        }

        const noiseBindings = noiseSessions.map((session, i) => ({
            sessionId: session.id,
            slotKind: 'provider_model',
            slotKey: new Uint8Array([30, i & 0xff, (i >> 8) & 0xff]),
            resourceId: noiseResources[i % noiseResources.length]!.id,
            resourceRevision: 1,
            nativeManagedId: mNoise.id,
        }));
        for (const chunk of portableQueryChunks({ values: noiseBindings, bindingsPerValue: 6 })) {
            await db.sessionTeamCredentialBinding.createMany({ data: [...chunk] });
        }

        // 960 Sessions cross PORTABLE_SQL_MAX_BOUND_PARAMETERS (950) into 2 chunks (950 + 10).
        const sessionRows = Array.from({ length: 960 }, (_, i) => ({
            id: `np-chunk-sess-${String(i).padStart(4, '0')}-${suffix}`,
            accountId: chunkedAccount.id,
            tag: `np-chunk-${i}-${suffix}`,
            encryptionMode: 'plain' as const,
            metadata: '{}',
        }));
        for (const chunk of portableQueryChunks({ values: sessionRows, bindingsPerValue: 5 })) {
            await db.session.createMany({ data: [...chunk] });
        }

        await db.sessionTeamCredentialBinding.createMany({
            data: [
                // Chunk 1 first & boundary items
                {
                    sessionId: sessionRows[0]!.id,
                    slotKind: 'provider_model',
                    slotKey: new Uint8Array([21, 0]),
                    resourceId: foreignResource.id,
                    resourceRevision: 1,
                    nativeManagedId: mChunk1First.id,
                },
                {
                    sessionId: sessionRows[949]!.id,
                    slotKind: 'provider_model',
                    slotKey: new Uint8Array([22, 0]),
                    resourceId: foreignResource.id,
                    resourceRevision: 1,
                    nativeManagedId: mChunk1Edge.id,
                },
                // Chunk 2 boundary & last items, plus cross-chunk duplicate managedMachine id
                {
                    sessionId: sessionRows[950]!.id,
                    slotKind: 'provider_model',
                    slotKey: new Uint8Array([23, 0]),
                    resourceId: foreignResource.id,
                    resourceRevision: 1,
                    nativeManagedId: mChunk2First.id,
                },
                {
                    sessionId: sessionRows[959]!.id,
                    slotKind: 'provider_model',
                    slotKey: new Uint8Array([24, 0]),
                    resourceId: foreignResource.id,
                    resourceRevision: 1,
                    nativeManagedId: mChunk2Last.id,
                },
                {
                    sessionId: sessionRows[955]!.id,
                    slotKind: 'provider_model',
                    slotKey: new Uint8Array([25, 0]),
                    resourceId: foreignResource.id,
                    resourceRevision: 1,
                    nativeManagedId: mChunk1First.id,
                },
                // Resource arm binding
                {
                    sessionId: foreignSession.id,
                    slotKind: 'provider_model',
                    slotKey: new Uint8Array([26, 0]),
                    resourceId: chunkedResource.id,
                    resourceRevision: 1,
                    nativeManagedId: mResourceArm.id,
                },
            ],
        });

        await db.$executeRawUnsafe('ANALYZE');

        const expectedIds = [
            chunk1FirstCustodian.id,
            chunk1EdgeCustodian.id,
            chunk2FirstCustodian.id,
            chunk2LastCustodian.id,
            resourceArmCustodian.id,
        ].sort();

        const run = await capture(() => inTx((tx) =>
            readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: chunkedAccount.id }),
        ));
        const canonical = await inTx((tx) => readCanonicalReferenceAccountIdsInTx(tx, chunkedAccount.id));

        expect([...run.result].sort()).toEqual(expectedIds);
        expect(run.result.length).toBe(expectedIds.length);
        expect([...run.result].sort()).toEqual([...canonical].sort());

        // 2 chunked session seeks (950 + 10) + 1 resource seek = 3 binding SELECTs, each using an exact index seek.
        const bindingSelects = run.statements.filter((stmt) =>
            isTopLevelTableSelect(stmt.query, 'SessionTeamCredentialBinding'),
        );
        expect(bindingSelects.length).toBe(3);
        for (const stmt of bindingSelects) {
            expect(hasOrInWhere(stmt.query)).toBe(false);
            const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                `EXPLAIN QUERY PLAN ${stmt.query}`,
                ...stmt.params,
            );
            const details = planRows.map((row) => row.detail);
            expect(
                !hasUnindexedBindingScan(details) && details.some(isExactBindingKeySeek),
                `chunked seek must use exact index:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
            ).toBe(true);
        }
    }, 60_000);
});
