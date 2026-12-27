import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1, getArtifactTeamResourceStoredKindsV1, LAUNCH_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, buildPromptLibraryPhysicalKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { db } from '@/storage/db';
import * as inTxModule from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { countTeamSharedArtifactsInTx } from './artifactTeamResourceQuery';
import { listArtifactHeadersForCallerInTx } from './artifactAccessService';
import { registerPromptLibraryRoutes } from '@/app/account/prompts/registerPromptLibraryRoutes';
import { listPromptLibraryRowsInTx } from '@/app/account/prompts/promptLibraryRows';

describe('W17-C Server Artifacts & Prompt Library SQL cost contracts (real SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w17c-artifacts-prompts-',
            initEncrypt: true,
            initFiles: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'none' },
        });
    }, 180_000);

    beforeEach(() => {
        harness.resetEnv();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('collapses teamArtifactCandidatesInTx (3->1) and countTeamSharedArtifactsInTx (5->1) with exact counts', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const admin = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'W17C Team' } });
        const otherTeam = await db.team.create({ data: { name: 'W17C Other Team' } });
        const memberMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: admin.id, role: 'admin' },
                { teamId: otherTeam.id, accountId: member.id, role: 'member' },
            ],
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('W17C Group') } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id, nativeContribution: true },
        });

        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const base = {
            accountId: owner.id,
            header: bytes({ title: 'Doc' }),
            body: bytes('Body'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            headerVersion: 1,
            bodyVersion: 1,
        };
        const kinds = getArtifactTeamResourceStoredKindsV1();
        const promptArtifact = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: kinds.prompts[0]! } });
        const workflowArtifact = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: kinds.workflows[0]! } });
        const reviewArtifact = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: kinds.reviews[0]! } });
        const otherTeamGrant = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: null } });
        const groupOnly = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: deriveArtifactStoredKindV1({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1 }) } });
        const groupWithDirectAdmin = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: 'v1:other:custom.v1' } });
        const otherTeamOnly = await db.artifact.create({ data: { ...base, id: randomUUID(), kind: kinds.prompts[0]! } });

        await db.artifactGrant.createMany({
            data: [
                ...[promptArtifact, workflowArtifact, reviewArtifact, otherTeamGrant].map(a => ({
                    artifactId: a.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' as const, createdByAccountId: owner.id,
                })),
                { artifactId: otherTeamGrant.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
                { artifactId: groupOnly.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
                { artifactId: groupWithDirectAdmin.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
                { artifactId: groupWithDirectAdmin.id, principalKind: 'account', accountId: admin.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
                { artifactId: otherTeamOnly.id, principalKind: 'team', teamId: otherTeam.id, accessLevel: 'view' as const, createdByAccountId: owner.id },
            ],
        });

        const statements: string[] = [];
        const observed = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(observed, event => {
            if (/^\s*SELECT\b/i.test(event.query)) statements.push(event.query);
        });
        await observed.$connect();
        try {
            const memberCounts = await observed.$transaction(tx => countTeamSharedArtifactsInTx(tx, {
                actorAccountId: member.id,
                sharedWithTeamId: team.id,
            }));
            expect(memberCounts).toEqual({
                ok: true,
                counts: { projectDocuments: 0, prompts: 1, workflows: 1, reviews: 1, otherArtifacts: 3 },
                exactCounts: { documents: 1, presets: 1 },
            });
            const grantSelects = statements.filter(q => /FROM\s+(?:["`]\w+["`]\.)?["`]?ArtifactGrant["`]?/i.test(q));
            const artifactCountSelects = statements.filter(q => /FROM\s+(?:["`]\w+["`]\.)?["`]?Artifact["`]?\b/i.test(q) && /COUNT\(/i.test(q));
            expect(grantSelects.length).toBe(1);
            expect(artifactCountSelects.length).toBe(1);

            const adminCounts = await observed.$transaction(tx => countTeamSharedArtifactsInTx(tx, {
                actorAccountId: admin.id,
                sharedWithTeamId: team.id,
            }));
            expect(adminCounts).toEqual({
                ok: true,
                counts: { projectDocuments: 0, prompts: 1, workflows: 1, reviews: 1, otherArtifacts: 2 },
                exactCounts: { documents: 1 },
            });

            const memberPage = await observed.$transaction(tx => listArtifactHeadersForCallerInTx(tx, {
                actorAccountId: member.id,
                sharedWithTeamId: team.id,
                limit: 10,
                cursor: null,
            }));
            const scopes = new Map(memberPage.map(item => [item.id, item.sharedWithTeamScope]));
            expect(scopes.get(otherTeamGrant.id)).toBe('team_and_group');
            expect(scopes.get(groupOnly.id)).toBe('group');
            expect(scopes.get(promptArtifact.id)).toBe('team');
        } finally {
            await observed.$disconnect();
        }
    });

    it('reads GET /v1/account/prompt-library in 1 single SQL statement with singleStatementRead: true', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const statements: string[] = [];
        const observed = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(observed, event => {
            if (/^\s*SELECT\b/i.test(event.query)) statements.push(event.query);
        });
        await observed.$connect();
        const snapshotSpy = vi.spyOn(inTxModule, 'inReadSnapshot');
        try {
            const direct = await observed.$transaction(tx => listPromptLibraryRowsInTx(tx, { accountId: account.id }));
            expect(direct).toEqual({ status: 'listed', rows: [] });
            expect(statements.length).toBe(1);

            snapshotSpy.mockClear();
            await withAuthenticatedTestApp(registerPromptLibraryRoutes, async app => {
                const res = await app.inject({
                    method: 'GET',
                    url: PROMPT_LIBRARY_ROWS_ROUTE_V1,
                    headers: { 'x-test-user-id': account.id },
                });
                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({ status: 'listed', rows: [] });
            });
            expect(snapshotSpy).toHaveBeenCalledWith(
                expect.any(Function),
                expect.objectContaining({ transactionClass: 'prompt-library-list', singleStatementRead: true }),
            );

            // Populate both a live plain row and a deleted tombstone and verify 1-statement decode + key selection.
            await db.userKVStore.createMany({
                data: [
                    {
                        accountId: account.id,
                        key: buildPromptLibraryPhysicalKeyV1('folders'),
                        version: 3,
                        value: Buffer.from(JSON.stringify({
                            t: 'plain',
                            v: { key: 'folders', value: { v: 1, folders: [], artifactHeadersById: {}, deletedLegacyFolderIds: [] } },
                        }), 'utf8'),
                    },
                    {
                        accountId: account.id,
                        key: buildPromptLibraryPhysicalKeyV1('skill-usage'),
                        version: 2,
                        value: null,
                    },
                ],
            });
            statements.length = 0;
            const populated = await observed.$transaction(tx => listPromptLibraryRowsInTx(tx, {
                accountId: account.id,
                keys: ['folders', 'skill-usage'],
            }));
            expect(statements.length).toBe(1);
            expect(populated).toEqual({
                status: 'listed',
                rows: [
                    {
                        key: 'folders',
                        revision: 3,
                        content: {
                            t: 'plain',
                            v: { key: 'folders', value: { v: 1, folders: [], artifactHeadersById: {}, deletedLegacyFolderIds: [] } },
                        },
                    },
                    { key: 'skill-usage', revision: 2, content: null },
                ],
            });
        } finally {
            await observed.$disconnect();
        }
    });
});
