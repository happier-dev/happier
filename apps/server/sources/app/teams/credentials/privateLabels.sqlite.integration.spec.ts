import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEncryptionFixtureAccount } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareCurrentE2eePrivateLabelForAccount } from '@/testkit/privateLabelFixture';

import {
    prepareTeamCredentialResourceDisplayNameForWriteInTx,
    projectTeamCredentialResourceDisplayNameForRecipient,
} from './privateLabels';

describe('Team credential private display labels', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-credential-labels-', initAuth: false });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const owner = await createEncryptionFixtureAccount('e2ee');
        const member = await createEncryptionFixtureAccount('e2ee');
        const team = await db.team.create({ data: { name: 'Shared connections' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' }, { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const seal = (audience: { teamIds?: string[] }) => prepareCurrentE2eePrivateLabelForAccount(owner.id,
            { entity: 'team_credential_resource', field: 'displayName', id: 'resource-1' }, 'Build provider', audience);
        const write = (label: Parameters<typeof prepareTeamCredentialResourceDisplayNameForWriteInTx>[0]['label']) => inTx(tx => prepareTeamCredentialResourceDisplayNameForWriteInTx({
            tx, ownerAccountId: owner.id, teamId: team.id, label,
        }));
        return { owner, member, team, seal, write };
    }

    it('admits only the Team audience and shows each reader one encrypted envelope', async () => {
        const f = await fixture();
        const label = await f.seal({ teamIds: [f.team.id] });
        const write = await f.write(label);
        if (write.kind !== 'ready') throw new Error(`Expected a ready label, received ${write.kind}`);
        expect(write.serialized).not.toContain('Build provider');
        expect(projectTeamCredentialResourceDisplayNameForRecipient({ serialized: write.serialized, recipientAccountId: f.member.id }))
            .toMatchObject({ content: { t: 'encrypted' },
                recipientEnvelope: label.recipients.find(recipient => recipient.accountId === f.member.id)!.envelope });
        expect(projectTeamCredentialResourceDisplayNameForRecipient({ serialized: write.serialized, recipientAccountId: 'former-member' }))
            .toMatchObject({ content: { t: 'encrypted' }, recipientEnvelope: null });
    });

    it('refuses a label that leaves out a ready member and shows a damaged one to nobody', async () => {
        const f = await fixture();
        expect(await f.write(await f.seal({}))).toEqual({ kind: 'invalid_recipients' });
        expect(projectTeamCredentialResourceDisplayNameForRecipient({ serialized: 'Build provider', recipientAccountId: f.owner.id }))
            .toEqual({ content: { t: 'plain', v: 'Build provider' }, recipientEnvelope: null, legacyPlaintext: true });
        expect(projectTeamCredentialResourceDisplayNameForRecipient({
            serialized: '{"content":{"t":"encrypted","c":"bad"},"recipients":[]}', recipientAccountId: f.owner.id,
        })).toBeNull();
    });
});
