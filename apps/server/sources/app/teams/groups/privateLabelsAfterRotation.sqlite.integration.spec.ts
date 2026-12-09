import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import {
    prepareTeamGroupNameForAutomatedWriteInTx,
    prepareTeamGroupNameForDirectoryInitialWriteInTx,
    projectTeamGroupNameForRecipient,
} from './privateLabels';

describe.runIf(pqcWriterActivationEnabled)('directory-written Team Group labels after rotation', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-directory-group-rotation-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_directory_group_rotation' },
        });
    }, 120_000);

    afterAll(async () => { await harness?.close(); });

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
