import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../../scripts/pgliteMigrationSession';
import { readManagedMachinesPolicyPublicationAccountIdsInTx } from '@/app/machines/managed/managedRows';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import {
    prepareNativeCredentialPolicyChangesInTx,
    publishNativeCredentialPolicyChangesInTx,
    readNativeCredentialPolicyPublicationAccountIdsInTx,
} from './nativePolicyChanges';

const HOME_ID = `srv_${'d'.repeat(32)}`;

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

function isTopLevelTableSelect(sql: string, tableName: string): boolean {
    const pattern = new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:["\`]?(?:main|public)["\`]?\\.)?["\`]?${tableName}["\`]?(?=[\\s,;.)]|$)`,
        'i',
    );
    return pattern.test(sql);
}

function hasOrInWhere(sql: string): boolean {
    const whereIdx = sql.search(/\bWHERE\b/i);
    if (whereIdx < 0) return false;
    return /\bOR\b/i.test(sql.slice(whereIdx));
}

const EXACT_BINDING_INDEX_NAMES = new Set([
    'SessionTeamCredentialBinding_pkey',
    'SessionTeamCredentialBinding_resourceId_sessionId_idx',
]);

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

describe('Native credential policy Account-scope PostgreSQL EXPLAIN, collation isolation, and chunking parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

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
        root = await mkdtemp(join(tmpdir(), 'happier-native-policy-idx-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'native-policy-index-seek-sql-cost' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('uses exact Session/Resource binding index scans without Seq Scan or STCB_native_managed_idx, preserves mixed-case ID isolation, and publishes exact policy changes', async () => {
        const suffix = randomUUID().slice(0, 8);
        const targetAccount = await db.account.create({
            data: { id: `Acc.PgPolicy_Case-A.${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const caseVariantAccount = await db.account.create({
            data: { id: `acc.pgpolicy_case-a.${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const emptyAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const foreignAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const sessionManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const overlapManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const caseVariantCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const unrelatedManagedCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });

        const team = await db.team.create({ data: { name: 'PG Native Policy Team' }, select: { id: true } });

        const targetSession = await db.session.create({
            data: {
                id: `Sess.PgPolicy_Case-A.${suffix}`,
                accountId: targetAccount.id,
                tag: `pg-np-target-${suffix}`,
                encryptionMode: 'plain',
                metadata: '{}',
            },
            select: { id: true },
        });
        const caseVariantSession = await db.session.create({
            data: {
                id: `sess.pgpolicy_case-a.${suffix}`,
                accountId: caseVariantAccount.id,
                tag: `pg-np-casevar-${suffix}`,
                encryptionMode: 'plain',
                metadata: '{}',
            },
            select: { id: true },
        });
        const foreignSession = await db.session.create({
            data: { accountId: foreignAccount.id, tag: `pg-np-foreign-${suffix}`, encryptionMode: 'plain', metadata: '{}' },
            select: { id: true },
        });

        const targetResource = await db.teamCredentialResource.create({
            data: {
                id: `Res:PgPolicy_Case-A.${suffix}`,
                teamId: team.id,
                custodianAccountId: targetAccount.id,
                displayName: 'PG Target Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });
        const caseVariantResource = await db.teamCredentialResource.create({
            data: {
                id: `res:pgpolicy_case-a.${suffix}`,
                teamId: team.id,
                custodianAccountId: caseVariantAccount.id,
                displayName: 'PG Case Variant Resource',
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
                displayName: 'PG Foreign Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });

        // Seed 250 noise TeamCredentialResource rows so PG planner chooses custodianAccountId index.
        await db.teamCredentialResource.createMany({
            data: Array.from({ length: 250 }, (_, i) => ({
                id: `pg-np-noise-res-${i}-${suffix}`,
                teamId: team.id,
                custodianAccountId: foreignAccount.id,
                displayName: `PG Noise Resource ${i}`,
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            })),
        });

        const createManaged = (custodianAccountId: string) => db.managedMachine.create({
            data: {
                homeId: HOME_ID,
                custodianAccountId,
                admittedActionRequestId: `pg-req-${randomUUID()}`,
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

        // Seed 1,000 unrelated noise Sessions + SessionTeamCredentialBindings so PG cost planner uses index seeks.
        const unrelatedSessions = Array.from({ length: 1_000 }, (_, i) => ({
            id: `pg-np-unrelated-sess-${i}-${suffix}`,
            accountId: foreignAccount.id,
            tag: `pg-np-unrelated-${i}-${suffix}`,
            encryptionMode: 'plain' as const,
            metadata: '{}',
        }));
        await db.session.createMany({ data: unrelatedSessions });

        const bindingRows = [
            {
                sessionId: targetSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([1, 0]),
                resourceId: foreignResource.id,
                resourceRevision: 1,
                nativeManagedId: managedBySession.id,
            },
            {
                sessionId: foreignSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([2, 0]),
                resourceId: targetResource.id,
                resourceRevision: 1,
                nativeManagedId: managedByResource.id,
            },
            {
                sessionId: targetSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([3, 0]),
                resourceId: targetResource.id,
                resourceRevision: 1,
                nativeManagedId: managedByOverlap.id,
            },
            {
                sessionId: targetSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([4, 0]),
                resourceId: targetResource.id,
                resourceRevision: 1,
                nativeManagedId: null,
            },
            {
                sessionId: caseVariantSession.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([5, 0]),
                resourceId: caseVariantResource.id,
                resourceRevision: 1,
                nativeManagedId: managedByCaseVariant.id,
            },
            ...unrelatedSessions.map((row, i) => ({
                sessionId: row.id,
                slotKind: 'provider_model',
                slotKey: new Uint8Array([10, i & 0xff, (i >> 8) & 0xff]),
                resourceId: foreignResource.id,
                resourceRevision: 1,
                nativeManagedId: unrelatedManaged.id,
            })),
        ];
        await db.sessionTeamCredentialBinding.createMany({ data: bindingRows });

        await db.$executeRawUnsafe('ANALYZE');

        const expectedTargetAccountIds = [
            sessionManagedCustodian.id,
            resourceManagedCustodian.id,
            overlapManagedCustodian.id,
        ].sort();

        const assertPgBindingPlans = async (statements: readonly DriverStatement[], expectedSelects: number) => {
            const bindingSelects = statements.filter((s) => isTopLevelTableSelect(s.query, 'SessionTeamCredentialBinding'));
            expect(bindingSelects.length).toBe(expectedSelects);
            for (const stmt of bindingSelects) {
                expect(hasOrInWhere(stmt.query)).toBe(false);
                const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                    `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                    ...stmt.params,
                );
                const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
                const seqScans = nodes.filter(
                    (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'SessionTeamCredentialBinding',
                );
                expect(seqScans).toEqual([]);
                const nativeManagedScans = nodes.filter((n) => n['Index Name'] === 'STCB_native_managed_idx');
                expect(nativeManagedScans).toEqual([]);
                const exactIndexNodes = nodes.filter(
                    (n) => typeof n['Index Name'] === 'string' && EXACT_BINDING_INDEX_NAMES.has(n['Index Name']),
                );
                expect(exactIndexNodes.length).toBeGreaterThan(0);
            }
        };

        // 1. Empty Account: 0 SessionTeamCredentialBinding SELECTs.
        const emptyRun = await capture(() => inTx((tx) =>
            readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: emptyAccount.id }),
        ));
        expect(emptyRun.result).toEqual([]);
        expect(emptyRun.statements.filter((s) => isTopLevelTableSelect(s.query, 'SessionTeamCredentialBinding'))).toEqual([]);

        // 2. Mixed-case/punctuation Account: exact canonical parity + PG index scans only.
        const targetRun = await capture(() => inTx((tx) =>
            readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: targetAccount.id }),
        ));
        const canonicalTarget = await inTx((tx) => readCanonicalReferenceAccountIdsInTx(tx, targetAccount.id));
        expect([...targetRun.result].sort()).toEqual(expectedTargetAccountIds);
        expect([...targetRun.result].sort()).toEqual([...canonicalTarget].sort());
        await assertPgBindingPlans(targetRun.statements, 2);

        // 3. Lowercase collation-control Account: strict binary ID isolation, zero cross-case leakage.
        const caseVarRun = await capture(() => inTx((tx) =>
            readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { accountId: caseVariantAccount.id }),
        ));
        const canonicalCaseVar = await inTx((tx) => readCanonicalReferenceAccountIdsInTx(tx, caseVariantAccount.id));
        expect([...caseVarRun.result].sort()).toEqual([caseVariantCustodian.id]);
        expect([...caseVarRun.result].sort()).toEqual([...canonicalCaseVar].sort());
        await assertPgBindingPlans(caseVarRun.statements, 2);

        // 4. End-to-end prepare/publish path persists exact AccountChange rows only.
        const publishRun = await capture(() => inTx(async (tx) => {
            const publish = await prepareNativeCredentialPolicyChangesInTx(tx, { accountId: targetAccount.id });
            await publish();
        }));
        await assertPgBindingPlans(publishRun.statements, 2);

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

        const emptyPublishRun = await capture(() => inTx((tx) =>
            publishNativeCredentialPolicyChangesInTx(tx, { accountId: emptyAccount.id }),
        ));
        expect(emptyPublishRun.statements.filter((s) => isTopLevelTableSelect(s.query, 'SessionTeamCredentialBinding'))).toEqual([]);
    });

    it('chunks >950 Account Sessions across portableQueryChunks boundaries with zero duplicates, zero skips, and zero OR clauses on PostgreSQL', async () => {
        const suffix = randomUUID().slice(0, 8);
        const chunkedAccount = await db.account.create({
            data: { id: `Acc.PgChunked_960.${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const foreignAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk1FirstCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk1EdgeCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk2FirstCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const chunk2LastCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceArmCustodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });

        const team = await db.team.create({ data: { name: 'PG Chunked Native Policy Team' }, select: { id: true } });
        const chunkedResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: chunkedAccount.id,
                displayName: 'PG Chunked Custodian Resource',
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
                displayName: 'PG Chunked Foreign Resource',
                disclosureCeiling: 'broker_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
            },
            select: { id: true },
        });
        const foreignSession = await db.session.create({
            data: { accountId: foreignAccount.id, tag: `pg-np-chunk-foreign-${suffix}`, encryptionMode: 'plain', metadata: '{}' },
            select: { id: true },
        });

        const createManaged = (custodianAccountId: string) => db.managedMachine.create({
            data: {
                homeId: HOME_ID,
                custodianAccountId,
                admittedActionRequestId: `pg-req-chunk-${randomUUID()}`,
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

        const sessionRows = Array.from({ length: 960 }, (_, i) => ({
            id: `pg-np-chunk-sess-${String(i).padStart(4, '0')}-${suffix}`,
            accountId: chunkedAccount.id,
            tag: `pg-np-chunk-${i}-${suffix}`,
            encryptionMode: 'plain' as const,
            metadata: '{}',
        }));
        await db.session.createMany({ data: sessionRows });

        await db.sessionTeamCredentialBinding.createMany({
            data: [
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

        const bindingSelects = run.statements.filter((s) => isTopLevelTableSelect(s.query, 'SessionTeamCredentialBinding'));
        expect(bindingSelects.length).toBe(3);
        for (const stmt of bindingSelects) {
            expect(hasOrInWhere(stmt.query)).toBe(false);
        }
    });
});
