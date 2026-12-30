import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
    PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    PrivateLabelRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { admitPrivateLabelRecipientsV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { sealE2eePrivateLabelForCensus } from '@/testkit/privateLabelFixture';
import { prepareTeamCredentialResourceDisplayNameForWriteInTx } from '@/app/teams/credentials/privateLabels';

import {
    registerAccountDirectoryPrivateLabelRecipientCensusRoute,
    registerPrivateLabelRecipientCensusRoute,
} from './registerPrivateLabelRecipientCensusRoute';

describe('private-label recipient census route authentication', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-private-label-census-auth-',
            initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it('keeps Account and Team label audiences within the authenticated author authority', async () => {
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownTeam = await db.team.create({ data: { name: 'Author Team' } });
        const otherTeam = await db.team.create({ data: { name: 'Other Team' } });
        for (const [teamId, accountId] of [[ownTeam.id, author.id], [otherTeam.id, other.id]] as const) {
            const admitted = await inTx(tx => admitTeamMemberInTx(tx, {
                teamId, accountId, role: 'owner', historyAccess: 'all_existing',
            }));
            expect(admitted.ok).toBe(true);
        }
        await withAuthenticatedTestApp(registerPrivateLabelRecipientCensusRoute, async app => {
            const census = (owner: unknown) => app.inject({ method: 'POST',
                url: '/v1/account/private-labels/recipient-census',
                headers: { 'x-test-user-id': author.id }, payload: { owner } });
            const own = await census({ kind: 'team', teamId: ownTeam.id });
            expect(own.statusCode, own.body).toBe(200);
            expect(own.json().contentEncryptionMode).toBe('plain');
            const foreignAccount = await census({ kind: 'account', accountId: other.id });
            const foreignTeam = await census({ kind: 'team', teamId: otherTeam.id });
            expect(foreignAccount.statusCode).toBe(403);
            expect(foreignTeam.statusCode).toBe(403);
        });
    });

    it.each([
        { transport: 'Account', readPath: PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
            sealPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, tokenKind: 'account' },
        { transport: 'Directory', readPath: ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
            sealPath: ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, tokenKind: 'account_directory' },
    ])('reports fresh label readiness independently from classical readiness on the $transport route', async ({
        readPath, sealPath, tokenKind,
    }) => {
        await getOrCreateServerIdentityId();
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        await withAuthenticatedTestApp(app => {
            registerPrivateLabelRecipientCensusRoute(app);
            registerAccountDirectoryPrivateLabelRecipientCensusRoute(app);
        }, async app => {
            const read = async (url: string) => {
                const response = await app.inject({ method: 'POST', url,
                    headers: { 'x-test-user-id': account.id, 'x-test-auth-token-kind': tokenKind },
                    payload: { owner: { kind: 'account', accountId: account.id } } });
                expect(response.statusCode, response.body).toBe(200);
                return PrivateLabelRecipientCensusResponseV1Schema.parse(response.json()).recipients;
            };
            expect(await read(readPath)).toMatchObject([{ readiness: { status: 'available' } }]);
            expect(await read(sealPath)).toMatchObject([
                { readiness: { status: 'unavailable', reason: 'encryption_setup_required' } },
            ]);
            await db.account.update({ where: { id: account.id }, data: { pqSigningPublicKey: Buffer.alloc(1952, 1) } });
            expect(await read(readPath)).toMatchObject([{ readiness: { status: 'available' } }]);
            expect(await read(sealPath)).toMatchObject([
                { readiness: { status: 'unavailable', reason: 'encryption_inconsistent' } },
            ]);
        });
    });

    it('prepares an exact standalone credential label for a friend and keeps existing grants editable', async () => {
        const author = await createRotatedE2eeAccount({ seed: 70 });
        const friend = await createRotatedE2eeAccount({ seed: 71 });
        const plainFriend = await db.account.create({ data: { encryptionMode: 'plain' } });
        const waitingFriend = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const unrelated = await createRotatedE2eeAccount({ seed: 72 });
        const accountIds = [friend.accountId, plainFriend.id, waitingFriend.id];
        const resourceId = 'standalone-credential-label';
        await db.userRelationship.createMany({ data: accountIds.flatMap(accountId => [
            { fromUserId: author.accountId, toUserId: accountId, status: 'friend' },
            { fromUserId: accountId, toUserId: author.accountId, status: 'friend' },
        ]) });

        await withAuthenticatedTestApp(registerPrivateLabelRecipientCensusRoute, async app => {
            const read = (owner: unknown, authorId = author.accountId) => app.inject({
                method: 'POST', url: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
                headers: { 'x-test-user-id': authorId }, payload: { owner },
            });
            const owner = { kind: 'account_audience', resourceId, accountIds } as const;
            expect((await read({ kind: 'account', accountId: author.accountId })).statusCode).toBe(200);
            const first = await read(owner);
            expect(first.statusCode, first.body).toBe(200);
            const census = PrivateLabelRecipientCensusResponseV1Schema.parse(first.json());
            expect(census.contentEncryptionMode).toBe('e2ee');
            expect(first.json().unencryptedAccountIds).toEqual([plainFriend.id]);
            expect(census.recipients.map(({ account }) => account.accountId).sort())
                .toEqual([author.accountId, friend.accountId].sort());
            const admits = admitPrivateLabelRecipientsV1({ ...owner, accountIds }, author.accountId);
            expect(census.recipients.every(({ account }) => admits(account.accountId))).toBe(true);
            expect(admits(unrelated.accountId)).toBe(false);
            const label = await sealE2eePrivateLabelForCensus(
                census.recipients, teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), 'Private shared credential',
            );
            const written = await inTx(tx => prepareTeamCredentialResourceDisplayNameForWriteInTx({
                tx, ownerAccountId: author.accountId, teamId: null, recipientAccountIds: accountIds, label,
            }));
            if (written.kind !== 'ready') throw new Error(`The writer refused the prepared label: ${written.kind}`);

            const denied = await read({ ...owner, accountIds: [...accountIds, unrelated.accountId] });
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toEqual({ error: 'forbidden' });

            await db.teamCredentialResource.create({ data: {
                id: resourceId, custodianAccountId: author.accountId, teamId: null,
                displayName: written.serialized,
                sourceBindingJson: '{}', disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
                accountGrants: { create: accountIds.map(accountId => ({ accountId, deliveryMode: 'direct' })) },
            } });
            await db.userRelationship.deleteMany({ where: {
                OR: [{ fromUserId: author.accountId }, { toUserId: author.accountId }],
            } });
            const retained = await read(owner);
            expect(retained.statusCode, retained.body).toBe(200);
            expect(PrivateLabelRecipientCensusResponseV1Schema.parse(retained.json()).recipients)
                .toEqual(census.recipients);
            expect((await read({ ...owner, resourceId: 'another-offer' })).statusCode).toBe(403);
            expect((await read(owner, unrelated.accountId)).statusCode).toBe(403);
        });
    });

    it('serves the prepared Team label audience while keeping the ordinary census complete', async () => {
        const author = await createRotatedE2eeAccount({ seed: 68 });
        const peer = await createRotatedE2eeAccount({ seed: 69 });
        const waiting = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const inconsistent = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.alloc(1952, 1),
        } });
        const team = await db.team.create({ data: { name: 'Mixed label audience' } });
        for (const [accountId, role] of [
            [author.accountId, 'owner'], [peer.accountId, 'member'], [waiting.id, 'member'], [inconsistent.id, 'member'],
        ] as const) {
            const admission = await inTx(tx => admitTeamMemberInTx(tx, {
                teamId: team.id, accountId, role, historyAccess: 'all_existing',
            }));
            expect(admission.ok).toBe(true);
        }
        await withAuthenticatedTestApp(registerPrivateLabelRecipientCensusRoute, async app => {
            const read = async (url: string, authorId = author.accountId) => {
                const response = await app.inject({ method: 'POST', url,
                    headers: { 'x-test-user-id': authorId }, payload: { owner: { kind: 'team', teamId: team.id } } });
                expect(response.statusCode, response.body).toBe(200);
                return PrivateLabelRecipientCensusResponseV1Schema.parse(response.json()).recipients;
            };
            const ids = (recipients: Awaited<ReturnType<typeof read>>) => recipients.map(({ account }) => account.accountId).sort();
            const ordinary = await read(PRIVATE_LABEL_RECIPIENT_CENSUS_PATH);
            expect(ids(ordinary)).toEqual([author.accountId, peer.accountId, waiting.id, inconsistent.id].sort());
            expect(ordinary.find(({ account }) => account.accountId === peer.accountId)?.signedXWingRecipient)
                .toMatchObject({ binding: { accountId: peer.accountId } });
            const prepared = await read(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH);
            expect(ids(prepared)).toEqual([author.accountId, peer.accountId, inconsistent.id].sort());
            expect(prepared.find(({ account }) => account.accountId === inconsistent.id)?.readiness)
                .toEqual({ status: 'unavailable', reason: 'encryption_inconsistent' });
            const waitingAuthor = await read(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, waiting.id);
            expect(waitingAuthor.find(({ account }) => account.accountId === waiting.id)?.readiness)
                .toEqual({ status: 'unavailable', reason: 'encryption_setup_required' });
        });
    });

    it('runs the canonical authentication prehandler with the normal and Directory paths inverted closed', async () => {
        const account = await db.account.create({
            data: { encryptionMode: 'plain' },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            app => {
                registerPrivateLabelRecipientCensusRoute(app);
                registerAccountDirectoryPrivateLabelRecipientCensusRoute(app);
            },
            async app => {
                const request = (path: string, kind: 'account' | 'terminal' | 'account_directory', owner: unknown) => app.inject({
                    method: 'POST',
                    url: path,
                    headers: {
                        'content-type': 'application/json',
                        'x-test-user-id': account.id,
                        ...(kind === 'account' ? {} : { 'x-test-auth-token-kind': kind }),
                    },
                    payload: { owner },
                });

                const [normalAccount, normalTerminal, normalDirectory, directoryDirectory, directoryAccount, directoryTeam] = await Promise.all([
                    request('/v1/account/private-labels/recipient-census', 'account', { kind: 'account', accountId: account.id }),
                    request('/v1/account/private-labels/recipient-census', 'terminal', { kind: 'account', accountId: account.id }),
                    request('/v1/account/private-labels/recipient-census', 'account_directory', { kind: 'account', accountId: account.id }),
                    request('/v1/account-directory/private-labels/recipient-census', 'account_directory', { kind: 'account', accountId: account.id }),
                    request('/v1/account-directory/private-labels/recipient-census', 'account', { kind: 'account', accountId: account.id }),
                    request('/v1/account-directory/private-labels/recipient-census', 'account_directory', { kind: 'team', teamId: 'team-1' }),
                ]);

                const malformed = await request('/v1/account-directory/private-labels/recipient-census', 'account_directory', { kind: 'account' });
                expect(malformed.statusCode).toBe(400);
                expect(malformed.json()).toMatchObject({ error: 'invalid-params' });

                expect(normalAccount.statusCode).toBe(200);
                expect(normalTerminal.statusCode).toBe(200);
                expect(normalDirectory.statusCode).toBe(403);
                expect(directoryDirectory.statusCode).toBe(200);
                expect(directoryAccount.statusCode).toBe(403);
                // This is handler-level denial after the Directory prehandler,
                // proving a Directory bearer cannot enumerate a Team audience.
                expect(directoryTeam.statusCode).toBe(403);
            },
        );
    });
});
