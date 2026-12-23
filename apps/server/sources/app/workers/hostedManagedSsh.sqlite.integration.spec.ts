import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNT_ID, HETZNER_PLUGIN_ID, HETZNER_PROVISIONER_ID } from '@happier-dev/plugins-machine-hetzner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { promoteSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { admitHostedManagedSsh } from './hostedManagedSsh';

describe('hosted SSH acquisition with a Plain Connected Account', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-hosted-ssh-', initEncrypt: true });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('opens the requester-owned Saved Secret selected during Connect and refuses another requester', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const provider = { pluginId: HETZNER_PLUGIN_ID, localId: HETZNER_PROVISIONER_ID };
        const ref = { service: { pluginId: HETZNER_PLUGIN_ID, localId: ACCOUNT_ID }, accountId: 'fixture-account' };
        const resourceId = 'fixture-hetzner-token';
        const token = 'fixture-owned-token';
        const promoted = await inTx(tx => promoteSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId, displayName: 'Hetzner token', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Hetzner token', kind: 'token', value: token } },
            nextSettings: null, profileMutations: [],
            referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} },
            connectedAccountCredentialMutation: {
                ref, authenticationModeId: 'token', expectedCredentialRevision: null, metadata: { scopes: [] },
                savedSecretResourceIds: [resourceId],
                content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } },
            },
        }));
        expect(promoted).toMatchObject({ ok: true, value: { resourceId } });

        const homeId = `srv_${'a'.repeat(32)}`;
        const url = 'https://home.example.test';
        const requestId = 'fixture-acquire';
        const launch = { provider, schemaVersion: 1, name: 'Hetzner guest', choices: {},
            credentials: [{ purpose: { consumer: provider, purpose: 'cloud-api' }, account: ref }] };
        const row = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: owner.id, admittedActionRequestId: requestId,
            admittedInput: { enrollmentAccountId: owner.id, computeInput: { selection: { kind: 'one-off', homeId, launch } } },
            launch, allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const descriptor: HomeConnectionDescriptorV1 = { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: url, revision: 1,
            endpoints: [{ kind: 'https', url }] };

        await expect(admitHostedManagedSsh({ row, requester: other.id, requestId, descriptor }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        const result = await admitHostedManagedSsh({ row, requester: owner.id, requestId, descriptor })
            .then(admitted => ({ status: 'ready', token: admitted.credential.value, requester: admitted.requester }))
            .catch(error => {
                if (error instanceof ManagedMachineError) return { status: error.code };
                throw error;
            });
        expect(result).toEqual({ status: 'ready', token, requester: owner.id });
    });
});
