import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerMachinePresetRoutes } from '@/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { ManagedMachinePresetListResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { listMachinePresets } from './machinePresetService';
import { storeOpaquePresetLaunch } from './managedRows';

const HOME_ID = `srv_${'b'.repeat(32)}`;

function isTopLevelSelectFrom(sql: string, tableName: string): boolean {
    return new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:[\`"]?(?:main|public)[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?=[\\s,;.)]|$)`,
        'i',
    ).test(sql);
}

function isFullCompositePresetSeek(detail: string): boolean {
    return /SEARCH\s+.*USING\s+(?:COVERING\s+)?INDEX\s+ManagedMachinePreset_homeId_custodianAccountId_idx\s*\(homeId=\?\s+AND\s+custodianAccountId=\?/i.test(detail)
        || /SEARCH\s+.*USING\s+(?:COVERING\s+)?INDEX\s+ManagedMachinePreset_homeId_teamId_idx\s*\(homeId=\?\s+AND\s+teamId=\?/i.test(detail);
}

describe('ManagedMachinePreset list index plans and scope parity (SQLite)', () => {
    let sqlite: LightSqliteHarness | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;
    let restoreConnectSpy: (() => void) | undefined;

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
            tempDirPrefix: 'happier-preset-list-idx-sqlite-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
            },
        });
    }, 180_000);

    afterAll(async () => {
        try {
            await sqlite?.close();
        } finally {
            restoreConnectSpy?.();
        }
    });

    it.each([20, 200])('reads only attached headers among %i visible presets', async count => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const ids = Array.from({ length: count }, () => randomUUID()).sort();
        const foreignId = randomUUID();
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Attached', setup: { scripts: [{ body: 'echo ready' }] } } } });
        await db.managedMachinePreset.createMany({ data: [...ids.map(id => ({ id, homeId: HOME_ID,
            custodianAccountId: actor.id, name: '', launch })),
            { id: foreignId, homeId: HOME_ID, custodianAccountId: outsider.id, name: '', launch }] });
        let headerRows = 0;
        const stop = observePrismaRequests(db, { after: (request, result) => {
            if (request.model === 'ManagedMachinePreset' && request.action === 'findMany' && Array.isArray(result)) headerRows += result.length;
        } });
        try {
            const attached = ids.slice(0, 2);
            const result = ManagedMachinePresetListResultV1Schema.parse(await listMachinePresets({ accountId: actor.id,
                input: { homeId: HOME_ID, projection: 'revisions', ids: [...attached, foreignId, 'missing'] } }));
            expect.soft(result).toMatchObject({ kind: 'revisions', presets: attached.map(id => ({ id })) });
            expect.soft(headerRows).toBeLessThanOrEqual(attached.length);
            headerRows = 0;
            expect(await listMachinePresets({ accountId: actor.id, input: { homeId: HOME_ID,
                projection: 'revisions', ids: [] } })).toEqual({ kind: 'revisions', presets: [] });
            expect.soft(headerRows).toBe(0);
            await withAuthenticatedTestApp(registerMachinePresetRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: '/v1/machines/presets/list',
                    headers: { 'x-test-user-id': actor.id }, payload: { homeId: HOME_ID,
                        projection: 'revisions', ids: attached } });
                expect(response.statusCode).toBe(200);
                expect(ManagedMachinePresetListResultV1Schema.parse(response.json()))
                    .toMatchObject({ kind: 'revisions', presets: attached.map(id => ({ id })) });
            });
        } finally { stop(); }
    });

    it('uses exact composite index seeks on SQLite (zero table or homeId-only scans) and preserves list/count/revisions/pagination parity', async () => {
        const personalOnlyActor = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const teamActor = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });

        const teamA = await db.team.create({ data: { name: 'Preset Team A' }, select: { id: true } });
        const teamB = await db.team.create({ data: { name: 'Preset Team B' }, select: { id: true } });
        const archivedTeam = await db.team.create({
            data: { name: 'Archived Preset Team', archivedAt: new Date() },
            select: { id: true },
        });
        const outsiderTeam = await db.team.create({ data: { name: 'Outsider Preset Team' }, select: { id: true } });

        await db.teamMembership.createMany({
            data: [
                { teamId: teamA.id, accountId: teamActor.id, role: 'member', status: 'active' },
                { teamId: teamB.id, accountId: teamActor.id, role: 'member', status: 'active' },
                { teamId: archivedTeam.id, accountId: teamActor.id, role: 'member', status: 'active' },
                { teamId: outsiderTeam.id, accountId: outsider.id, role: 'owner', status: 'active' },
            ],
        });

        const launch = storeOpaquePresetLaunch({
            contentEncryptionMode: 'plain',
            recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Indexed Preset', setup: { scripts: [{ body: 'echo ok' }] } } },
        });

        const ownPersonalId = `mp-own-personal-${randomUUID().slice(0, 8)}`;
        const teamActorPersonalId = `mp-actor-personal-${randomUUID().slice(0, 8)}`;
        const teamAPresetId = `mp-team-a-${randomUUID().slice(0, 8)}`;
        const teamBPresetId = `mp-team-b-${randomUUID().slice(0, 8)}`;
        const archivedTeamPresetId = `mp-team-archived-${randomUUID().slice(0, 8)}`;
        const outsiderPresetId = `mp-outsider-${randomUUID().slice(0, 8)}`;

        // Seed 600 unrelated Home-wide presets across other Accounts and Teams so any homeId-only scan is exposed.
        const noiseAccountIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            noiseAccountIds.push((await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } })).id);
        }
        const noiseTeamIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            noiseTeamIds.push((await db.team.create({ data: { name: `Preset Noise Team ${i}` }, select: { id: true } })).id);
        }

        const presetRows: Prisma.ManagedMachinePresetCreateManyInput[] = [
            { id: ownPersonalId, homeId: HOME_ID, custodianAccountId: personalOnlyActor.id, name: '', launch },
            { id: teamActorPersonalId, homeId: HOME_ID, custodianAccountId: teamActor.id, name: '', launch },
            { id: teamAPresetId, homeId: HOME_ID, teamId: teamA.id, name: '', launch },
            { id: teamBPresetId, homeId: HOME_ID, teamId: teamB.id, name: '', launch },
            { id: archivedTeamPresetId, homeId: HOME_ID, teamId: archivedTeam.id, name: '', launch },
            { id: outsiderPresetId, homeId: HOME_ID, teamId: outsiderTeam.id, name: '', launch },
            ...Array.from({ length: 300 }, (_, i): Prisma.ManagedMachinePresetCreateManyInput => ({
                id: `mp-noise-acct-${String(i).padStart(4, '0')}`,
                homeId: HOME_ID,
                custodianAccountId: noiseAccountIds[i % noiseAccountIds.length]!,
                name: '',
                launch,
            })),
            ...Array.from({ length: 300 }, (_, i): Prisma.ManagedMachinePresetCreateManyInput => ({
                id: `mp-noise-team-${String(i).padStart(4, '0')}`,
                homeId: HOME_ID,
                teamId: noiseTeamIds[i % noiseTeamIds.length]!,
                name: '',
                launch,
            })),
        ];
        for (const chunk of portableQueryChunks({ values: presetRows, bindingsPerValue: 5 })) {
            await db.managedMachinePreset.createMany({ data: [...chunk] });
        }

        const assertCompositePresetSeeks = async (phase: string, run: () => Promise<void>) => {
            captured.length = 0;
            captureActive = true;
            try {
                await run();
            } finally {
                captureActive = false;
            }
            const presetSelects = captured.filter((stmt) =>
                /^\s*SELECT\b/i.test(stmt.query)
                && /[`"]?ManagedMachinePreset[`"]?(?=[\s,;.)]|$)/.test(stmt.query),
            );
            expect(presetSelects.length, `${phase}: expected ManagedMachinePreset SELECTs`).toBeGreaterThan(0);

            for (const stmt of presetSelects) {
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map((row) => row.detail);
                const hasBadScan = details.some((detail) => /\bSCAN\b/i.test(detail) || /\bMULTI-INDEX\s+OR\b/i.test(detail));
                const hasCompositeSeek = details.some(isFullCompositePresetSeek);
                expect(
                    !hasBadScan && hasCompositeSeek,
                    `${phase}: expected exact composite index seek without SCAN/MULTI-INDEX OR:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
                ).toBe(true);
            }
        };

        const runPlanSuite = async (phase: string) => {
            // 1. Personal-only user (0 Teams) — previously degraded to (homeId=?) before ANALYZE and full SCAN after ANALYZE.
            await assertCompositePresetSeeks(`${phase}:personal-only`, async () => {
                const res = await listMachinePresets({
                    accountId: personalOnlyActor.id,
                    input: { homeId: HOME_ID },
                });
                expect(res.kind).toBe('listed');
                if (res.kind !== 'listed') throw new Error('expected listed');
                expect(res.presets.map((p) => p.id)).toEqual([ownPersonalId]);
            });

            // 2. User with personal + multiple Teams — previously degraded to (homeId=?) / MULTI-INDEX OR.
            await assertCompositePresetSeeks(`${phase}:personal-and-teams`, async () => {
                const res = await listMachinePresets({
                    accountId: teamActor.id,
                    input: { homeId: HOME_ID },
                });
                expect(res.kind).toBe('listed');
                if (res.kind !== 'listed') throw new Error('expected listed');
                expect(res.presets.map((p) => p.id)).toEqual([teamActorPersonalId, teamAPresetId, teamBPresetId].sort());
            });

            // 3. Account-owner filter skips all TeamMembership / Team reads.
            captured.length = 0;
            captureActive = true;
            try {
                const res = await listMachinePresets({
                    accountId: teamActor.id,
                    input: { homeId: HOME_ID, owner: { kind: 'account', accountId: teamActor.id } },
                });
                expect(res.kind).toBe('listed');
                if (res.kind !== 'listed') throw new Error('expected listed');
                expect(res.presets.map((p) => p.id)).toEqual([teamActorPersonalId]);
            } finally {
                captureActive = false;
            }
            expect(
                captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'TeamMembership') || isTopLevelSelectFrom(stmt.query, 'Team')),
                `${phase}: owner.kind=account must execute 0 Team/TeamMembership queries`,
            ).toEqual([]);

            // 4. Unauthorized Team owner filter short-circuits with 0 ManagedMachinePreset queries.
            captured.length = 0;
            captureActive = true;
            try {
                const res = await listMachinePresets({
                    accountId: teamActor.id,
                    input: { homeId: HOME_ID, owner: { kind: 'team', teamId: outsiderTeam.id } },
                });
                expect(res).toEqual({ kind: 'listed', presets: [] });
            } finally {
                captureActive = false;
            }
            expect(
                captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'ManagedMachinePreset')),
                `${phase}: unauthorized owner.kind=team must execute 0 ManagedMachinePreset queries`,
            ).toEqual([]);
        };

        await runPlanSuite('sqlite-before-analyze');
        await db.$executeRawUnsafe('ANALYZE');
        await runPlanSuite('sqlite-after-analyze');

        // 5. Parity across count, revisions, includeArchived, other-account owner, and limit+cursor pagination.
        expect(await listMachinePresets({
            accountId: teamActor.id,
            input: { homeId: HOME_ID, projection: 'count' },
        })).toEqual({ kind: 'count', count: 3 });

        expect(await listMachinePresets({
            accountId: teamActor.id,
            input: { homeId: HOME_ID, projection: 'count', includeArchived: true },
        })).toEqual({ kind: 'count', count: 4 });

        const revs = await listMachinePresets({
            accountId: teamActor.id,
            input: { homeId: HOME_ID, projection: 'revisions', includeArchived: true },
        });
        expect(revs.kind).toBe('revisions');
        if (revs.kind !== 'revisions') throw new Error('expected revisions');
        expect(revs.presets.map((p) => p.id)).toEqual(
            [teamActorPersonalId, teamAPresetId, teamBPresetId, archivedTeamPresetId].sort(),
        );
        expect(revs.presets.find((p) => p.id === archivedTeamPresetId)?.archivedAt).toBeTypeOf('number');

        expect(await listMachinePresets({
            accountId: teamActor.id,
            input: { homeId: HOME_ID, owner: { kind: 'account', accountId: outsider.id } },
        })).toEqual({ kind: 'listed', presets: [] });

        // Keyset pagination across personal + team scopes.
        const page1 = await listMachinePresets({
            accountId: teamActor.id,
            input: { homeId: HOME_ID, limit: 2 },
        });
        expect(page1.kind).toBe('listed');
        if (page1.kind !== 'listed') throw new Error('expected page1');
        expect(page1.presets.length).toBe(2);
        expect(page1.cursor).toBe(page1.presets[1]!.id);

        const page2 = await listMachinePresets({
            accountId: teamActor.id,
            input: { homeId: HOME_ID, limit: 2, cursor: page1.cursor },
        });
        expect(page2.kind).toBe('listed');
        if (page2.kind !== 'listed') throw new Error('expected page2');
        expect(page2.cursor).toBeUndefined();
        expect([...page1.presets, ...page2.presets].map((p) => p.id)).toEqual(
            [teamActorPersonalId, teamAPresetId, teamBPresetId].sort(),
        );
    });
});
