import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDbMaintenanceClient, db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { materializePluginCollectionContractsFromManifestTx } from './contracts';
import { countTeamSharedCollectionsInTx, listSharedCollectionResources } from './sharingResourceService';

describe('Team-shared PluginCollection candidate index plans and authorization parity (SQLite)', () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-team-coll-idx-sqlite-',
            initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it('avoids full PluginCollectionRow scans on SQLite and preserves owner, member, group, guest, cross-Team, and revocation parity', async () => {
        const pluginId = `example.team.coll.idx.${randomUUID().slice(0, 8)}`;
        const collectionId = 'items';
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Team collection index parity',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: collectionId,
                    schemaVersion: 1,
                    rowIdField: 'id',
                    schema: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', maxLength: 64 },
                            title: { type: 'string', maxLength: 128 },
                        },
                        required: ['id', 'title'],
                        additionalProperties: false,
                    },
                    serverReadable: ['id'],
                    indexes: [],
                }],
            },
        };
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contractRef = refs[0]!;
        const contractRow = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId, collectionId },
        });

        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const groupMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teamGuest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const directGuest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const revocableMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherTeamMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        await db.accountPluginIntent.create({
            data: {
                accountId: owner.id,
                pluginId,
                desiredVersion: '1.0.0',
                enabled: true,
                offlineUiHosting: 'disabled',
                writableCollections: [...refs],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: owner.id,
                pluginId,
                version: '1.0.0',
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: manifest,
                collectionContracts: [...refs],
                uiSlots: [],
            },
        });

        const team = await db.team.create({ data: { name: 'Collection Target Team' } });
        const otherTeam = await db.team.create({ data: { name: 'Collection Other Team' } });

        const groupMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: groupMember.id, role: 'member' },
        });
        const revocableMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: revocableMember.id, role: 'member' },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: teamMember.id, role: 'member' },
                { teamId: team.id, accountId: teamGuest.id, role: 'guest' },
                { teamId: team.id, accountId: directGuest.id, role: 'guest' },
                { teamId: otherTeam.id, accountId: otherTeamMember.id, role: 'member' },
            ],
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Coll Group') } });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: groupMembership.id, nativeContribution: true },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: revocableMembership.id, nativeContribution: true },
            ],
        });

        const makeRow = (rowId: string, deletedAt: Date | null = null) => ({
            id: `pcr-${rowId}-${randomUUID().slice(0, 6)}`,
            accountId: owner.id,
            pluginId,
            collectionId,
            rowId,
            revision: 1,
            schemaVersion: contractRef.schemaVersion,
            contractId: contractRow.id,
            contractDigest: contractRef.contractDigest,
            contentEnvelope: { t: 'plain', v: { id: rowId, title: `Row ${rowId}` } },
            deletedAt,
        });

        const teamOnlyRow = makeRow('team-only');
        const groupOnlyRow = makeRow('group-only');
        const teamAndGroupRow = makeRow('team-and-group');
        const directGuestRow = makeRow('direct-guest');
        const deletedTeamRow = makeRow('deleted-team', new Date(1_700_000_000_000));
        const otherTeamRow = makeRow('other-team');

        // Seed 600 unrelated multi-tenant rows across noise teams so any full-table scan is exposed.
        const noiseTeams: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            noiseTeams.push((await db.team.create({ data: { name: `Coll Noise Team ${i}` } })).id);
        }
        const noiseRows = Array.from({ length: 600 }, (_, i) => makeRow(`noise-${String(i).padStart(4, '0')}`));
        for (const chunk of portableQueryChunks({
            values: [teamOnlyRow, groupOnlyRow, teamAndGroupRow, directGuestRow, deletedTeamRow, otherTeamRow, ...noiseRows],
            bindingsPerValue: 11,
        })) {
            await db.pluginCollectionRow.createMany({ data: [...chunk] });
        }

        const allGrants = [
            { rowDbId: teamOnlyRow.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: groupOnlyRow.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: teamAndGroupRow.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: teamAndGroupRow.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: directGuestRow.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: directGuestRow.id, principalKind: 'account', accountId: directGuest.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: deletedTeamRow.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { rowDbId: otherTeamRow.id, principalKind: 'team', teamId: otherTeam.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            ...noiseRows.map((row, i) => ({
                rowDbId: row.id,
                principalKind: 'team',
                teamId: noiseTeams[i % noiseTeams.length]!,
                accessLevel: 'view' as const,
                createdByAccountId: owner.id,
            })),
        ];
        for (const chunk of portableQueryChunks({ values: allGrants, bindingsPerValue: 7 })) {
            await db.pluginCollectionGrant.createMany({ data: [...chunk] });
        }

        // 1. Capture SQLite SQL + EXPLAIN QUERY PLAN for countTeamSharedCollectionsInTx (before & after ANALYZE).
        const captured: DriverStatement[] = [];
        let captureActive = false;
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
        const observed = await createDbMaintenanceClient('sqlite');
        try {
            const assertNoRowScan = async (phase: string) => {
                captured.length = 0;
                captureActive = true;
                try {
                    const counted = await observed.$transaction(tx => countTeamSharedCollectionsInTx(tx, {
                        actorAccountId: groupMember.id,
                        sharedWithTeamId: team.id,
                    }));
                    expect(counted, `${phase}: groupMember count`).toEqual({
                        ok: true,
                        collections: [{ collection: { pluginId, collectionId }, count: 4 }],
                    });
                } finally {
                    captureActive = false;
                }

                const relevant = captured.filter(stmt =>
                    /^\s*SELECT\b/i.test(stmt.query)
                    && /[`"]?PluginCollection(?:Row|Grant)[`"]?/.test(stmt.query),
                );
                expect(relevant.length, `${phase}: expected collection/grant SELECT statements`).toBeGreaterThan(0);

                for (const stmt of relevant) {
                    const planRows = await observed.$queryRawUnsafe<Array<{ detail: string }>>(
                        `EXPLAIN QUERY PLAN ${stmt.query}`,
                        ...stmt.params,
                    );
                    const details = planRows.map(row => row.detail);
                    const rowOrGrantAliases = new Set<string>(['PluginCollectionRow', 'PluginCollectionGrant']);
                    for (const match of stmt.query.matchAll(/[`"]?PluginCollection(?:Row|Grant)[`"]?\s+(?:AS\s+)?[`"]?([A-Za-z_]\w*)[`"]?/gi)) {
                        if (match[1]) rowOrGrantAliases.add(match[1]);
                    }
                    const badScans = details.filter(detail => {
                        const scanMatch = /\bSCAN\s+(?:(?:[`"]?main[`"]?\.)?[`"]?([A-Za-z_]\w*)[`"]?)/i.exec(detail);
                        return Boolean(scanMatch?.[1] && rowOrGrantAliases.has(scanMatch[1]));
                    });
                    expect(badScans, `${phase}: unexpected SCAN on PluginCollectionRow/Grant:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`).toEqual([]);
                }
            };

            await assertNoRowScan('sqlite-before-analyze');
            await observed.$executeRawUnsafe('ANALYZE');
            await assertNoRowScan('sqlite-after-analyze');
        } finally {
            connectSpy.mockRestore();
            await observed.$disconnect();
        }

        // 2. Authorization parity across listSharedCollectionResources and countTeamSharedCollectionsInTx.
        const scoped = { pluginId, collectionId, readerContext: contractRef, sharedWithTeamId: team.id, projection: 'identity' as const };
        const countFor = (actorAccountId: string, sharedWithTeamId = team.id) =>
            inReadSnapshot(tx => countTeamSharedCollectionsInTx(tx, { actorAccountId, sharedWithTeamId }));

        expect(await countFor(owner.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 4 }] });
        expect(await countFor(teamMember.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 2 }] });
        expect(await countFor(groupMember.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 4 }] });
        expect(await countFor(directGuest.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 1 }] });
        expect(await countFor(teamGuest.id)).toEqual({ ok: true, collections: [] });
        expect(await countFor(otherTeamMember.id, team.id)).toEqual({ ok: true, collections: [] });
        expect(await countFor(otherTeamMember.id, otherTeam.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 1 }] });
        expect(await countFor(outsider.id, team.id)).toEqual({ ok: true, collections: [] });

        const groupList = await listSharedCollectionResources(groupMember.id, scoped);
        expect(groupList.identities?.map(row => ({ rowId: row.rowId, scope: row.sharedWithTeamScope })).sort((a, b) => a.rowId.localeCompare(b.rowId))).toEqual([
            { rowId: 'direct-guest', scope: 'group' },
            { rowId: 'group-only', scope: 'group' },
            { rowId: 'team-and-group', scope: 'team_and_group' },
            { rowId: 'team-only', scope: 'team' },
        ]);
        const memberList = await listSharedCollectionResources(teamMember.id, scoped);
        expect(memberList.identities?.map(row => ({ rowId: row.rowId, scope: row.sharedWithTeamScope })).sort((a, b) => a.rowId.localeCompare(b.rowId))).toEqual([
            { rowId: 'team-and-group', scope: 'team' },
            { rowId: 'team-only', scope: 'team' },
        ]);
        expect((await listSharedCollectionResources(outsider.id, scoped)).identities).toEqual([]);

        // Revocation: removing group membership drops group-only rows; suspending membership drops all rows.
        expect(await countFor(revocableMember.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 4 }] });
        await db.teamGroupMembership.deleteMany({ where: { teamGroupId: group.id, teamMembershipId: revocableMembership.id } });
        expect(await countFor(revocableMember.id)).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 2 }] });
        await db.teamMembership.update({ where: { id: revocableMembership.id }, data: { status: 'suspended' } });
        expect(await countFor(revocableMember.id)).toEqual({ ok: true, collections: [] });
    });
});
