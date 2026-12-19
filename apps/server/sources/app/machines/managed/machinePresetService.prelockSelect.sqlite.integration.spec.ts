import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    archiveMachinePreset,
    createMachinePreset,
    restoreMachinePreset,
    rewriteMachinePresetContentInTx,
    updateMachinePreset,
} from './machinePresetService';
import { ManagedMachineError } from './managedRows';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

const LAUNCH_FIXTURE = {
    provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
    schemaVersion: 1,
    name: 'Launch guest',
    choices: { image: 'linux' },
} as const;

function makePlainPresetContent(name: string) {
    return {
        t: 'plain' as const,
        v: { v: 1 as const, name, launch: LAUNCH_FIXTURE },
    };
}

function readSelectObject(args: unknown): Record<string, unknown> | undefined {
    if (typeof args !== 'object' || args === null || !('select' in args)) return undefined;
    const select = (args as { select?: unknown }).select;
    return typeof select === 'object' && select !== null ? (select as Record<string, unknown>) : undefined;
}

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Machine preset pre-lock discovery minimal select (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observePresetMutation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args }) => {
                queries.push({ model, action, select: readSelectObject(args) });
            },
        });
        try {
            const { result, summary } = await captureSqlTelemetry(run);
            return { result, summary, queries, sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    function assertPrelockDiscoverySelect(
        queries: readonly ObservedQuery[],
        sqlStatements: readonly string[],
        action: 'findFirst' | 'findUnique',
    ) {
        const presetQueries = queries.filter(
            (q) => q.model === 'ManagedMachinePreset' && q.action === action,
        );
        expect(
            presetQueries.length,
            `expected ManagedMachinePreset.${action} pre-lock discovery query`,
        ).toBeGreaterThanOrEqual(1);

        const prelock = presetQueries[0]!;
        expect(
            prelock.select,
            `ManagedMachinePreset.${action} pre-lock discovery must use an explicit minimal select`,
        ).toBeDefined();
        expect(prelock.select!.custodianAccountId).toBe(true);
        expect(prelock.select!.teamId).toBe(true);
        expect(prelock.select!.controllerMachineId).toBe(true);
        expect(prelock.select!.setup).toBeUndefined();
        expect(prelock.select!.launch).toBeUndefined();
        expect(Object.keys(prelock.select!).sort()).toEqual([
            'controllerMachineId',
            'custodianAccountId',
            'teamId',
        ]);

        const presetSelectSqls = sqlStatements.filter(
            (sql) => /\bSELECT\b/i.test(sql) && /["`]ManagedMachinePreset["`]/i.test(sql),
        );
        expect(
            presetSelectSqls.length,
            'expected raw SQLite SELECT against ManagedMachinePreset',
        ).toBeGreaterThanOrEqual(1);
        const prelockSql = presetSelectSqls[0]!;
        expect(prelockSql).not.toMatch(/["`]setup["`]/);
        expect(prelockSql).not.toMatch(/["`]launch["`]/);
    }

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-preset-prelock-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
        });
    }, 600_000);

    afterEach(async () => {
        observedSql = [];
        if (!harness) return;
        await harness.resetDbTables([
            () => db.managedMachinePreset.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedPresetFixture() {
        const homeId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = `preset-prelock-${randomUUID()}`;

        const created = await createMachinePreset({
            accountId: owner.id,
            input: {
                homeId,
                id: presetId,
                owner: { kind: 'account', accountId: owner.id },
                contentEncryptionMode: 'plain',
                content: makePlainPresetContent('Initial preset'),
                recipients: [],
                stopWhenQuiet: true,
            },
        });
        expect(created).toMatchObject({
            kind: 'saved',
            preset: { id: presetId, homeId, revision: 0, stopWhenQuiet: true },
        });
        return { homeId, owner, outsider, presetId };
    }

    it('omits setup and launch on pre-lock discovery in updateMachinePreset while preserving updates, conflicts, and foreign/missing refusals', async () => {
        const { homeId, owner, outsider, presetId } = await seedPresetFixture();

        // 1) Owner update succeeds and uses lean pre-lock select before post-lock full refetch.
        const updated = await observePresetMutation(() =>
            updateMachinePreset({
                accountId: owner.id,
                input: {
                    homeId,
                    id: presetId,
                    expectedRevision: 0,
                    patch: {
                        stopWhenQuiet: false,
                        content: makePlainPresetContent('Updated preset'),
                    },
                },
            }),
        );
        expect(updated.result).toMatchObject({
            kind: 'saved',
            preset: {
                id: presetId,
                revision: 1,
                stopWhenQuiet: false,
                content: makePlainPresetContent('Updated preset'),
            },
        });
        assertPrelockDiscoverySelect(updated.queries, updated.sqlStatements, 'findFirst');
        expect(updated.summary).toBeDefined();
        expect(countTableVerb(updated.summary!, 'SELECT', 'ManagedMachinePreset')).toBeGreaterThanOrEqual(2);

        // 2) Stale expectedRevision returns exact conflict with lean pre-lock select.
        const conflict = await observePresetMutation(() =>
            updateMachinePreset({
                accountId: owner.id,
                input: {
                    homeId,
                    id: presetId,
                    expectedRevision: 0,
                    patch: { stopWhenQuiet: true },
                },
            }),
        );
        expect(conflict.result).toEqual({ kind: 'conflict', currentRevision: 1 });
        assertPrelockDiscoverySelect(conflict.queries, conflict.sqlStatements, 'findFirst');

        // 3) Foreign owner is refused with preset_not_found and lean pre-lock select.
        const foreign = await observePresetMutation(() =>
            updateMachinePreset({
                accountId: outsider.id,
                input: {
                    homeId,
                    id: presetId,
                    expectedRevision: 1,
                    patch: { stopWhenQuiet: true },
                },
            }),
        );
        expect(foreign.result).toEqual({ kind: 'refused', code: 'preset_not_found' });
        assertPrelockDiscoverySelect(foreign.queries, foreign.sqlStatements, 'findFirst');

        // 4) Missing preset returns preset_not_found with only the lean pre-lock discovery query.
        const missing = await observePresetMutation(() =>
            updateMachinePreset({
                accountId: owner.id,
                input: {
                    homeId,
                    id: `missing-${randomUUID()}`,
                    expectedRevision: 0,
                    patch: { stopWhenQuiet: false },
                },
            }),
        );
        expect(missing.result).toEqual({ kind: 'refused', code: 'preset_not_found' });
        assertPrelockDiscoverySelect(missing.queries, missing.sqlStatements, 'findFirst');
        expect(countTableVerb(missing.summary!, 'SELECT', 'ManagedMachinePreset')).toBe(1);
    });

    it('omits setup and launch on pre-lock discovery in archiveMachinePreset and restoreMachinePreset while preserving lifecycle, conflicts, and foreign/missing refusals', async () => {
        const { homeId, owner, outsider, presetId } = await seedPresetFixture();

        // 1) Archive succeeds with lean pre-lock discovery select.
        const archived = await observePresetMutation(() =>
            archiveMachinePreset({
                accountId: owner.id,
                input: { homeId, id: presetId, expectedRevision: 0 },
            }),
        );
        expect(archived.result).toMatchObject({
            kind: 'saved',
            preset: { id: presetId, revision: 1, archivedAt: expect.any(Number) },
        });
        assertPrelockDiscoverySelect(archived.queries, archived.sqlStatements, 'findFirst');
        expect(countTableVerb(archived.summary!, 'SELECT', 'ManagedMachinePreset')).toBeGreaterThanOrEqual(2);

        // 2) Restore succeeds with lean pre-lock discovery select.
        const restored = await observePresetMutation(() =>
            restoreMachinePreset({
                accountId: owner.id,
                input: { homeId, id: presetId, expectedRevision: 1 },
            }),
        );
        expect(restored.result).toMatchObject({
            kind: 'saved',
            preset: { id: presetId, revision: 2 },
        });
        if (restored.result.kind === 'saved') {
            expect(restored.result.preset.archivedAt).toBeUndefined();
        }
        assertPrelockDiscoverySelect(restored.queries, restored.sqlStatements, 'findFirst');

        // 3) Stale expectedRevision returns conflict.
        const conflict = await observePresetMutation(() =>
            archiveMachinePreset({
                accountId: owner.id,
                input: { homeId, id: presetId, expectedRevision: 0 },
            }),
        );
        expect(conflict.result).toEqual({ kind: 'conflict', currentRevision: 2 });
        assertPrelockDiscoverySelect(conflict.queries, conflict.sqlStatements, 'findFirst');

        // 4) Foreign owner and missing preset return preset_not_found with lean pre-lock discovery.
        const foreign = await observePresetMutation(() =>
            archiveMachinePreset({
                accountId: outsider.id,
                input: { homeId, id: presetId, expectedRevision: 2 },
            }),
        );
        expect(foreign.result).toEqual({ kind: 'refused', code: 'preset_not_found' });
        assertPrelockDiscoverySelect(foreign.queries, foreign.sqlStatements, 'findFirst');

        const missing = await observePresetMutation(() =>
            archiveMachinePreset({
                accountId: owner.id,
                input: { homeId, id: `missing-${randomUUID()}`, expectedRevision: 0 },
            }),
        );
        expect(missing.result).toEqual({ kind: 'refused', code: 'preset_not_found' });
        assertPrelockDiscoverySelect(missing.queries, missing.sqlStatements, 'findFirst');
        expect(countTableVerb(missing.summary!, 'SELECT', 'ManagedMachinePreset')).toBe(1);
    });

    it('omits setup and launch on pre-lock discovery in rewriteMachinePresetContentInTx while preserving rewrites, conflicts, not_found, and auth refusals', async () => {
        const { owner, outsider, presetId } = await seedPresetFixture();
        const rewrittenContent = makePlainPresetContent('Rewritten preset');

        // 1) Owner rewrite succeeds with lean pre-lock findUnique select and persists rewritten launch payload.
        const rewritten = await observePresetMutation(() =>
            inTx((tx) =>
                rewriteMachinePresetContentInTx(tx, {
                    context: { accountId: owner.id },
                    presetId,
                    expectedRevision: 0,
                    replacement: { content: rewrittenContent, recipients: [] },
                }),
            ),
        );
        expect(rewritten.result).toEqual({ kind: 'saved', revision: 1 });
        assertPrelockDiscoverySelect(rewritten.queries, rewritten.sqlStatements, 'findUnique');
        expect(countTableVerb(rewritten.summary!, 'SELECT', 'ManagedMachinePreset')).toBeGreaterThanOrEqual(2);

        const stored = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        expect(stored.revision).toBe(1);
        expect(stored.launch).toEqual({
            contentEncryptionMode: 'plain',
            content: rewrittenContent,
            recipients: [],
            stopWhenQuiet: true,
        });

        // 2) Stale expectedRevision returns conflict.
        const conflict = await observePresetMutation(() =>
            inTx((tx) =>
                rewriteMachinePresetContentInTx(tx, {
                    context: { accountId: owner.id },
                    presetId,
                    expectedRevision: 0,
                    replacement: { content: makePlainPresetContent('Conflict preset'), recipients: [] },
                }),
            ),
        );
        expect(conflict.result).toEqual({ kind: 'conflict', currentRevision: 1 });
        assertPrelockDiscoverySelect(conflict.queries, conflict.sqlStatements, 'findUnique');

        // 3) Missing preset returns not_found with only the lean pre-lock discovery query.
        const missing = await observePresetMutation(() =>
            inTx((tx) =>
                rewriteMachinePresetContentInTx(tx, {
                    context: { accountId: owner.id },
                    presetId: `missing-${randomUUID()}`,
                    expectedRevision: 0,
                    replacement: { content: rewrittenContent, recipients: [] },
                }),
            ),
        );
        expect(missing.result).toEqual({ kind: 'not_found' });
        assertPrelockDiscoverySelect(missing.queries, missing.sqlStatements, 'findUnique');
        expect(countTableVerb(missing.summary!, 'SELECT', 'ManagedMachinePreset')).toBe(1);

        // 4) Foreign owner is rejected with ManagedMachineError('permission_denied') after lean pre-lock discovery.
        observedSql = [];
        const foreignQueries: ObservedQuery[] = [];
        const stopForeign = observeSqliteRequests({
            before: ({ model, action, args }) => {
                foreignQueries.push({ model, action, select: readSelectObject(args) });
            },
        });
        let caughtError: unknown;
        try {
            await inTx((tx) =>
                rewriteMachinePresetContentInTx(tx, {
                    context: { accountId: outsider.id },
                    presetId,
                    expectedRevision: 1,
                    replacement: { content: makePlainPresetContent('Foreign attempt'), recipients: [] },
                }),
            );
        } catch (error) {
            caughtError = error;
        } finally {
            stopForeign();
        }
        expect(caughtError).toBeInstanceOf(ManagedMachineError);
        expect((caughtError as ManagedMachineError).code).toBe('permission_denied');
        assertPrelockDiscoverySelect(foreignQueries, observedSql, 'findUnique');
    });
});
