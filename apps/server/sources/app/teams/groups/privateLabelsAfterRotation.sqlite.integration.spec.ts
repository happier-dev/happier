import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { isPrivateLabelOfTeamV1, openPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import {
    prepareTeamGroupNameForAutomatedWriteInTx,
    prepareTeamGroupNameForDirectoryInitialWriteInTx,
    projectTeamGroupNameForRecipient,
} from './privateLabels';

describe('directory-written Team Group labels after rotation', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-directory-group-rotation-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_directory_group_rotation' },
        });
    }, 120_000);

    afterAll(async () => { await harness?.close(); });

    it('delivers Directory Group labels to ready Team members while another member is waiting', async () => {
        const author = await createRotatedE2eeAccount({ seed: 58 });
        const member = await createRotatedE2eeAccount({ seed: 59 });
        const waiting = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const team = await db.team.create({ data: { name: 'Mixed Directory' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: author.accountId, role: 'owner' },
            { teamId: team.id, accountId: member.accountId, role: 'member' },
            { teamId: team.id, accountId: waiting.id, role: 'member' },
        ] });
        const groupId = 'mixed-directory-group';
        const initial = await inTx(tx => prepareTeamGroupNameForDirectoryInitialWriteInTx({
            tx, authorAccountId: author.accountId, teamId: team.id, groupId, value: 'Initial label',
        }));
        expect(initial.kind).toBe('ready');
        if (initial.kind !== 'ready') throw new Error('Expected the authorized Directory Group label');
        const renamed = await inTx(tx => prepareTeamGroupNameForAutomatedWriteInTx({
            tx, teamId: team.id, groupId, currentSerialized: initial.serialized, nextValue: 'Renamed label',
        }));
        expect(renamed.kind).toBe('ready');
        if (renamed.kind !== 'ready') throw new Error('Expected the renamed Directory Group label');

        const kem = await loadXWingDraft11();
        for (const [result, value] of [[initial, 'Initial label'], [renamed, 'Renamed label']] as const) {
            for (const recipient of [author, member]) {
                const projection = projectTeamGroupNameForRecipient({
                    serialized: result.serialized, recipientAccountId: recipient.accountId,
                });
                if (projection.kind !== 'available' || !projection.label.recipientEnvelope) {
                    throw new Error('Expected the author and ready member to receive the label');
                }
                const dataKey = openEncryptedDataKeyEnvelopeV1({
                    envelope: decodeBase64(projection.label.recipientEnvelope.encryptedDataKey),
                    recipient: recipient.currentRecipient, purpose: 'private-label', kem,
                });
                if (!dataKey) throw new Error('Expected the author and ready member to open the label key');
                expect(openPrivateLabelV1({
                    binding: { entity: 'team_group', field: 'name', id: groupId },
                    label: projection.label, dataKey, readPolicy: { kind: 'team-resource' },
                })).toBe(value);
                // The label names its Team, so the waiting member can get its key later.
                expect(isPrivateLabelOfTeamV1({ binding: { entity: 'team_group', field: 'name', id: groupId },
                    content: projection.label.content, dataKey, teamId: team.id })).toBe(true);
            }
            expect(projectTeamGroupNameForRecipient({ serialized: result.serialized, recipientAccountId: waiting.id }))
                .toMatchObject({ kind: 'available', label: { recipientEnvelope: null } });
        }
    });

    it.each(['e2ee', 'plain'] as const)('refuses an encrypted Directory rename while the only Team member has no key (%s)', async encryptionMode => {
        const author = await createRotatedE2eeAccount();
        const keyless = await db.account.create({ data: { encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const team = await db.team.create({ data: { name: 'Keyless Directory' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: author.accountId, role: 'owner' },
            { teamId: team.id, accountId: keyless.id, role: 'member' },
        ] });
        const groupId = `keyless-directory-group-${encryptionMode}`;
        const initial = await inTx(tx => prepareTeamGroupNameForDirectoryInitialWriteInTx({
            tx, authorAccountId: author.accountId, teamId: team.id, groupId, value: 'Initial label',
        }));
        if (initial.kind !== 'ready') throw new Error('Expected the authorized Directory Group label');
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: author.accountId } });
        // The new name has no server-readable fallback; it waits for someone who holds the key.
        expect(await inTx(tx => prepareTeamGroupNameForAutomatedWriteInTx({
            tx, teamId: team.id, groupId, currentSerialized: initial.serialized, nextValue: 'Provider-only rename',
        }))).toEqual({ kind: 'recipient_unavailable' });
    });

    it('opens initial and renamed labels with current custody and removes a departed recipient', async () => {
        const author = await createRotatedE2eeAccount({ seed: 56 });
        const member = await createRotatedE2eeAccount({ seed: 57 });
        const team = await db.team.create({ data: { name: 'Directory' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: author.accountId, role: 'owner' },
            { teamId: team.id, accountId: member.accountId, role: 'member' },
        ] });
        const binding = { entity: 'team_group', field: 'name', id: 'group-directory-rotation' } as const;
        const kem = await loadXWingDraft11();
        const expectReadableOnlyByCurrentKey = (serialized: string, value: string) => {
            const projection = projectTeamGroupNameForRecipient({ serialized, recipientAccountId: member.accountId });
            if (projection.kind !== 'available' || !projection.label.recipientEnvelope) {
                throw new Error('Expected the current member envelope');
            }
            const envelope = decodeBase64(projection.label.recipientEnvelope.encryptedDataKey);
            const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope, recipient: member.currentRecipient,
                purpose: 'private-label', kem });
            expect(dataKey).toHaveLength(32);
            if (!dataKey) throw new Error('Expected the current member to open the label key');
            expect(openPrivateLabelV1({ binding, label: projection.label, dataKey, readPolicy: { kind: 'team-resource' } }))
                .toBe(value);
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: member.retiredContent.secretKey }))
                .toBeNull();
        };

        const initial = await inTx(tx => prepareTeamGroupNameForDirectoryInitialWriteInTx({
            tx, authorAccountId: author.accountId, teamId: team.id, groupId: binding.id, value: 'Initial label',
        }));
        if (initial.kind !== 'ready') throw new Error(`Unexpected initial label result ${initial.kind}`);
        expectReadableOnlyByCurrentKey(initial.serialized, 'Initial label');

        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: author.accountId } } });
        const renamed = await inTx(tx => prepareTeamGroupNameForAutomatedWriteInTx({
            tx, teamId: team.id, groupId: binding.id, currentSerialized: initial.serialized, nextValue: 'Renamed label',
        }));
        if (renamed.kind !== 'ready') throw new Error(`Unexpected renamed label result ${renamed.kind}`);
        expectReadableOnlyByCurrentKey(renamed.serialized, 'Renamed label');
        expect(projectTeamGroupNameForRecipient({ serialized: renamed.serialized, recipientAccountId: author.accountId }))
            .toMatchObject({ kind: 'available', label: { recipientEnvelope: null } });
    });
});
