import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { resolveTeamCredentialEntitlementsForResourceInTx, resolveTeamCredentialEntitlementsForResourcesInTx,
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT } from './resourceAccess';

describe('Team credential audience batching on SQLite', () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-credential-audience-batch-', initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it('resolves exact membership across large recipient and native binding sets', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Credential audience' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Credential group') } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const recipients = Array.from({ length: 1_050 }, (_, i) => ({ accountId: `audience-account-${i}`, membershipId: `audience-seat-${i}` }));
        for (const chunk of portableQueryChunks({ values: recipients, bindingsPerValue: 8 })) {
            await db.account.createMany({ data: chunk.map(({ accountId }) => ({ id: accountId, encryptionMode: 'plain' })) });
            await db.teamMembership.createMany({ data: chunk.map(({ accountId, membershipId }) => ({
                id: membershipId, teamId: team.id, accountId, role: 'member',
            })) });
            await db.teamGroupMembership.createMany({ data: chunk.filter(row => row !== recipients.at(-2)).map(({ membershipId }) => ({
                teamId: team.id, teamGroupId: group.id, teamMembershipId: membershipId, nativeContribution: true,
            })) });
        }
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id, custodianAccountId: owner.id, displayName: 'Group credential', enabled: true,
                disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: '{}',
                groupGrants: { create: { teamGroupId: group.id, deliveryMode: JSON.stringify(['brokered']) } },
            },
            select: TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
        });
        const accountIds = recipients.map(({ accountId }) => accountId);
        const single = await inReadSnapshot(tx => resolveTeamCredentialEntitlementsForResourceInTx(tx, { resource, accountIds }));
        const batch = await inReadSnapshot(tx => resolveTeamCredentialEntitlementsForResourcesInTx(tx,
            accountIds.map(accountId => ({ resource, accountId }))));
        expect(batch).toEqual(accountIds.map(id => single.get(id)));
        expect(batch.map(decision => decision.ok)).toEqual(recipients.map((_, i) => i !== recipients.length - 2));
    });
});
