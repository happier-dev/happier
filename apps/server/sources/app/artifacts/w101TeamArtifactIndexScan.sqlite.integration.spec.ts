import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1, getArtifactTeamResourceStoredKindsV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createDbMaintenanceClient, db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { listArtifactHeaderPageForCaller } from './artifactAccessService';
import { countTeamSharedArtifactsInTx, readTeamArtifactPagePositionsInTx, resolveTeamArtifactScopeInTx } from './artifactTeamResourceQuery';

describe('W101-2 Team Artifact candidate index plans and authorization parity (SQLite)', () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w101-2-team-artifact-sqlite-',
            initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it('eliminates LEFT JOIN TeamGroup + OR full scans on SQLite and preserves exact cross-Account, cross-Team, folder, group, and revocation parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const groupMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const folderReader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const directReader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const revocableMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherTeamOnlyMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({ data: { name: 'W101-2 Target Team' } });
        const otherTeam = await db.team.create({ data: { name: 'W101-2 Other Team' } });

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
                { teamId: team.id, accountId: folderReader.id, role: 'guest' },
                { teamId: team.id, accountId: directReader.id, role: 'guest' },
                { teamId: otherTeam.id, accountId: otherTeamOnlyMember.id, role: 'member' },
                { teamId: otherTeam.id, accountId: groupMember.id, role: 'member' },
            ],
        });

        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Target Group') } });
        const archivedGroup = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel('Archived Group'), archivedAt: new Date(1_700_000_000_000) },
        });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: groupMembership.id, nativeContribution: true },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: revocableMembership.id, nativeContribution: true },
                { teamId: team.id, teamGroupId: archivedGroup.id, teamMembershipId: groupMembership.id, nativeContribution: true },
            ],
        });

        const sharedFolder = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Folder Root' } });
        const childFolder = await db.artifactSharedFolder.create({
            data: { accountId: owner.id, name: 'Folder Child', parentId: sharedFolder.id },
        });
        await db.artifactSharedFolderGrant.create({
            data: {
                folderId: sharedFolder.id,
                principalKind: 'account',
                accountId: folderReader.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const base = {
            accountId: owner.id,
            header: bytes({ title: 'W101-2 Doc' }),
            body: bytes('Body'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            headerVersion: 1,
            bodyVersion: 1,
        };
        const promptKind = getArtifactTeamResourceStoredKindsV1().prompts[0]!;
        const docKind = deriveArtifactStoredKindV1({ kind: 'markdown' });
        const t0 = 1_700_000_000_000;

        // Target team artifacts covering every candidate arm (direct team, direct group, team+group,
        // direct-account on group-granted, folder-admitted on team-granted, folder-admitted on group-granted,
        // archived-group direct grant, deleted item, and otherTeam item).
        const teamOnly = { ...base, id: `w101-team-only-${randomUUID().slice(0, 6)}`, kind: promptKind, updatedAt: new Date(t0 + 1_000) };
        const groupOnly = { ...base, id: `w101-group-only-${randomUUID().slice(0, 6)}`, kind: promptKind, updatedAt: new Date(t0 + 2_000) };
        const teamAndGroup = { ...base, id: `w101-team-group-${randomUUID().slice(0, 6)}`, kind: promptKind, updatedAt: new Date(t0 + 3_000) };
        const groupWithDirectReader = { ...base, id: `w101-group-direct-${randomUUID().slice(0, 6)}`, kind: docKind, updatedAt: new Date(t0 + 4_000) };
        const teamInSharedFolder = {
            ...base,
            id: `w101-team-folder-${randomUUID().slice(0, 6)}`,
            kind: docKind,
            sharedFolderId: childFolder.id,
            updatedAt: new Date(t0 + 5_000),
        };
        const groupInSharedFolder = {
            ...base,
            id: `w101-group-folder-${randomUUID().slice(0, 6)}`,
            kind: docKind,
            sharedFolderId: childFolder.id,
            updatedAt: new Date(t0 + 6_000),
        };
        const archivedGroupItem = { ...base, id: `w101-arch-grp-${randomUUID().slice(0, 6)}`, kind: docKind, updatedAt: new Date(t0 + 7_000) };
        const deletedTeamItem = {
            ...base,
            id: `w101-deleted-${randomUUID().slice(0, 6)}`,
            kind: promptKind,
            deletedAt: new Date(t0 + 8_000),
            updatedAt: new Date(t0 + 8_000),
        };
        const otherTeamItem = { ...base, id: `w101-other-team-${randomUUID().slice(0, 6)}`, kind: promptKind, updatedAt: new Date(t0 + 9_000) };

        // Seed 1,200 multi-tenant noise artifacts & grants across 15 unrelated teams to exercise index selection.
        const noiseTeams: Array<typeof team> = [];
        for (let i = 0; i < 15; i += 1) {
            noiseTeams.push(await db.team.create({ data: { name: `Noise Team ${i}` } }));
        }
        const noiseGroups: Array<typeof group> = [];
        for (let i = 0; i < noiseTeams.length; i += 1) {
            noiseGroups.push(await db.teamGroup.create({
                data: { teamId: noiseTeams[i]!.id, name: storedPlainPrivateLabel(`Noise Group ${i}`) },
            }));
        }
        const noiseOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const noiseFolders = Array.from({ length: 200 }, (_, i) => ({
            id: `w101-noise-folder-${String(i).padStart(3, '0')}-${randomUUID().slice(0, 6)}`,
            accountId: noiseOwner.id,
            name: `Noise Folder ${i}`,
        }));
        for (const chunk of portableQueryChunks({ values: noiseFolders, bindingsPerValue: 3 })) {
            await db.artifactSharedFolder.createMany({ data: [...chunk] });
        }
        const noiseArtifacts = Array.from({ length: 1_200 }, (_, i) => ({
            ...base,
            id: `w101-noise-${String(i).padStart(4, '0')}-${randomUUID().slice(0, 6)}`,
            kind: promptKind,
            ...(i < 1_100 ? { sharedFolderId: noiseFolders[i % noiseFolders.length]!.id } : {}),
            updatedAt: new Date(t0 - (i + 1) * 1_000),
        }));

        const allArtifacts = [
            teamOnly,
            groupOnly,
            teamAndGroup,
            groupWithDirectReader,
            teamInSharedFolder,
            groupInSharedFolder,
            archivedGroupItem,
            deletedTeamItem,
            otherTeamItem,
            ...noiseArtifacts,
        ];
        for (const chunk of portableQueryChunks({ values: allArtifacts, bindingsPerValue: 10 })) {
            await db.artifact.createMany({ data: [...chunk] });
        }

        const allGrants = [
            { artifactId: teamOnly.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: groupOnly.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: teamAndGroup.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: teamAndGroup.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: groupWithDirectReader.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: groupWithDirectReader.id, principalKind: 'account', accountId: directReader.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: teamInSharedFolder.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: groupInSharedFolder.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: archivedGroupItem.id, principalKind: 'group', teamGroupId: archivedGroup.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: deletedTeamItem.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            { artifactId: otherTeamItem.id, principalKind: 'team', teamId: otherTeam.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            ...noiseArtifacts.map((artifact, i) => i % 2 === 0
                ? {
                    artifactId: artifact.id,
                    principalKind: 'team',
                    teamId: noiseTeams[i % noiseTeams.length]!.id,
                    accessLevel: 'view' as const,
                    createdByAccountId: owner.id,
                }
                : {
                    artifactId: artifact.id,
                    principalKind: 'group',
                    teamGroupId: noiseGroups[i % noiseGroups.length]!.id,
                    accessLevel: 'view' as const,
                    createdByAccountId: owner.id,
                }),
        ];
        for (const chunk of portableQueryChunks({ values: allGrants, bindingsPerValue: 7 })) {
            await db.artifactGrant.createMany({ data: [...chunk] });
        }

        // 1. Verify SQLite EXPLAIN QUERY PLAN before and after ANALYZE on the REAL SQL emitted by
        // countTeamSharedArtifactsInTx and readTeamArtifactPagePositionsInTx.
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
            const assertPlansAreIndexSeeking = async (phase: string) => {
                captured.length = 0;
                captureActive = true;
                try {
                    const counted = await observed.$transaction(tx => countTeamSharedArtifactsInTx(tx, {
                        actorAccountId: folderReader.id,
                        sharedWithTeamId: team.id,
                    }));
                    expect(counted, `${phase}: folderReader count`).toMatchObject({
                        ok: true,
                        counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 2 },
                    });
                    const positions = await observed.$transaction(async tx => {
                        const scope = await resolveTeamArtifactScopeInTx(tx, {
                            actorAccountId: groupMember.id,
                            sharedWithTeamId: team.id,
                        });
                        if (!scope.ok) throw new Error(scope.error);
                        return readTeamArtifactPagePositionsInTx(tx, scope, {
                            actorAccountId: groupMember.id,
                            limit: 20,
                            cursor: null,
                        });
                    });
                    expect(positions.map(row => row.id).sort(), `${phase}: groupMember page`).toEqual([
                        teamOnly.id,
                        groupOnly.id,
                        teamAndGroup.id,
                        groupWithDirectReader.id,
                        teamInSharedFolder.id,
                        groupInSharedFolder.id,
                    ].sort());
                } finally {
                    captureActive = false;
                }

                const candidateQueries = captured.filter(stmt =>
                    /^\s*SELECT\b/i.test(stmt.query) && /[`"]?ArtifactGrant[`"]?/.test(stmt.query),
                );
                expect(candidateQueries.length, `${phase}: expected ArtifactGrant candidate queries`).toBeGreaterThanOrEqual(2);

                for (const stmt of candidateQueries) {
                    expect(stmt.query, `${phase}: must not emit LEFT JOIN TeamGroup`).not.toMatch(/LEFT\s+JOIN\s+[`"]?TeamGroup[`"]?/i);
                    const planRows = await observed.$queryRawUnsafe<Array<{ detail: string }>>(
                        `EXPLAIN QUERY PLAN ${stmt.query}`,
                        ...stmt.params,
                    );
                    const details = planRows.map(row => row.detail);
                    const badScans = details.filter(detail => {
                        if (/\bLEFT-JOIN\b/i.test(detail)) return true;
                        if (detail.includes('ArtifactSharedFolderGrant_')) return false;
                        return /\bSCAN\s+(?:g|dg|a|"ArtifactGrant"|"Artifact")\b/i.test(detail);
                    });
                    expect(badScans, `${phase}: unexpected SCAN/LEFT-JOIN in SQLite plan:\n${details.join('\n')}`).toEqual([]);
                    expect(
                        details.some(detail => detail.includes('ArtifactGrant_teamId_artifactId_idx')),
                        `${phase}: expected ArtifactGrant_teamId_artifactId_idx seek:\n${details.join('\n')}`,
                    ).toBe(true);
                    expect(
                        details.some(detail => detail.includes('ArtifactGrant_teamGroupId_artifactId_idx')),
                        `${phase}: expected ArtifactGrant_teamGroupId_artifactId_idx seek:\n${details.join('\n')}`,
                    ).toBe(true);
                }
            };

            await assertPlansAreIndexSeeking('sqlite-before-analyze');
            await observed.$executeRawUnsafe('ANALYZE');
            await assertPlansAreIndexSeeking('sqlite-after-analyze');
        } finally {
            connectSpy.mockRestore();
            await observed.$disconnect();
        }

        // 2. Ironclad authorization parity: owner, team member, group member, folder-admitted reader
        // (both team-granted and group-granted items in shared folder), direct-account reader,
        // revoked member, cross-Team member, and non-member outsider.
        const pageFor = (actorAccountId: string, sharedWithTeamId = team.id) =>
            listArtifactHeaderPageForCaller({ actorAccountId, sharedWithTeamId, limit: 20, cursor: null });
        const countFor = (actorAccountId: string, sharedWithTeamId = team.id) =>
            inReadSnapshot(tx => countTeamSharedArtifactsInTx(tx, { actorAccountId, sharedWithTeamId }));

        // Team member (not in group): sees team grants ONLY, excludes group-only & archived-group & otherTeam & deleted.
        const memberPage = await pageFor(teamMember.id);
        expect(memberPage.items.map(item => ({ id: item.id, scope: item.sharedWithTeamScope }))).toEqual([
            { id: teamInSharedFolder.id, scope: 'team' },
            { id: teamAndGroup.id, scope: 'team' },
            { id: teamOnly.id, scope: 'team' },
        ]);
        expect(await countFor(teamMember.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 2, workflows: 0, reviews: 0, otherArtifacts: 1 },
        });

        // Group member: sees team grants + active group grants (with exact sharingScope), excludes archived group & otherTeam.
        const groupPage = await pageFor(groupMember.id);
        expect(groupPage.items.map(item => ({ id: item.id, scope: item.sharedWithTeamScope }))).toEqual([
            { id: groupInSharedFolder.id, scope: 'group' },
            { id: teamInSharedFolder.id, scope: 'team' },
            { id: groupWithDirectReader.id, scope: 'group' },
            { id: teamAndGroup.id, scope: 'team_and_group' },
            { id: groupOnly.id, scope: 'group' },
            { id: teamOnly.id, scope: 'team' },
        ]);
        expect(await countFor(groupMember.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 3, workflows: 0, reviews: 0, otherArtifacts: 3 },
        });

        // Folder-admitted guest (no team/group principal role): admitted ONLY to the two items inside childFolder
        // (one team-granted, one group-granted), verifying BOTH arms of directItemsAdmittedByFolder.
        const folderPage = await pageFor(folderReader.id);
        expect(folderPage.items.map(item => ({ id: item.id, scope: item.sharedWithTeamScope }))).toEqual([
            { id: groupInSharedFolder.id, scope: 'group' },
            { id: teamInSharedFolder.id, scope: 'team' },
        ]);
        expect(await countFor(folderReader.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 2 },
        });

        // Direct account reader on a group-granted item (guest in team): exercises direct Arm 4 (teamGroupId IN).
        const directPage = await pageFor(directReader.id);
        expect(directPage.items.map(item => ({ id: item.id, scope: item.sharedWithTeamScope }))).toEqual([
            { id: groupWithDirectReader.id, scope: 'group' },
        ]);
        expect(await countFor(directReader.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 1 },
        });

        // Owner sees every non-deleted artifact granted to team or its groups (including archivedGroupItem via direct Arm 4).
        const ownerPage = await pageFor(owner.id);
        expect(ownerPage.items.map(item => item.id).sort()).toEqual([
            teamOnly.id,
            groupOnly.id,
            teamAndGroup.id,
            groupWithDirectReader.id,
            teamInSharedFolder.id,
            groupInSharedFolder.id,
            archivedGroupItem.id,
        ].sort());

        // Cross-Team isolation: otherTeamOnlyMember gets zero rows for target team, and sees only otherTeamItem in otherTeam.
        expect((await pageFor(otherTeamOnlyMember.id, team.id)).items).toEqual([]);
        expect(await countFor(otherTeamOnlyMember.id, team.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 0 },
        });
        expect((await pageFor(otherTeamOnlyMember.id, otherTeam.id)).items.map(item => item.id)).toEqual([otherTeamItem.id]);

        // Cross-Account / non-member outsider refusal.
        expect((await pageFor(outsider.id, team.id)).items).toEqual([]);
        expect(await countFor(outsider.id, team.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 0 },
        });

        // Revocation: before suspension revocableMember sees all 6 items; after group removal loses group-only items;
        // after membership suspension loses all access immediately.
        expect((await pageFor(revocableMember.id)).items).toHaveLength(6);
        await db.teamGroupMembership.deleteMany({
            where: { teamGroupId: group.id, teamMembershipId: revocableMembership.id },
        });
        expect((await pageFor(revocableMember.id)).items.map(item => item.id).sort()).toEqual([
            teamOnly.id,
            teamAndGroup.id,
            teamInSharedFolder.id,
        ].sort());
        await db.teamMembership.update({
            where: { id: revocableMembership.id },
            data: { status: 'suspended' },
        });
        expect((await pageFor(revocableMember.id)).items).toEqual([]);
        expect(await countFor(revocableMember.id)).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 0 },
        });
    });
});
