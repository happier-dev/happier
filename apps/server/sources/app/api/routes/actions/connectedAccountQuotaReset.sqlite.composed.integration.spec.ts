import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { expect, it } from 'vitest';

import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { resolveMachineAccess } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { machineOperationSupportForTest } from '@/testkit/machineOperationSupport.testkit';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

it('mints quota reset on a shared Machine for the requester while preserving custodian admission', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-quota-reset-admission-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        const [custodian, requester] = await Promise.all([
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
        ]);
        const machineId = randomUUID();
        const keys = installationKeyPairFixture();
        await db.machine.create({ data: {
            id: machineId, accountId: custodian.id, active: true, lastActiveAt: new Date(),
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'quota fixture', platform: process.platform,
                happyCliVersion: 'test', homeDir: harness.baseDir, happyHomeDir: harness.baseDir }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            ...machineOperationSupportForTest(),
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId,
            principal: { kind: 'account', accountId: requester.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved' });
        expect(await resolveMachineAccess({ actorAccountId: requester.id, machineId }))
            .toMatchObject({ owned: false, role: 'use', accessState: 'ready' });

        registerExternalActionRoutes(app);
        const actionId = 'connectedServices.quota.reset';
        const post = async (accountId: string, profileId: string) => {
            const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' },
                kind: 'account', authority: 'present_user' });
            const response = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId, envelope: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId },
                    input: { machineId, serviceId: 'example.quota/reset-fixture', profileId, providerCreditId: 'fixture-credit' } } },
            });
            if (response.statusCode !== 200) {
                const refusal = response.json();
                return { statusCode: response.statusCode, code: refusal.code, cause: refusal.failureCause?.errorCode };
            }
            return { statusCode: response.statusCode, binding: ExternalActionExecutionAuthorizationV1Schema.parse(response.json()).binding };
        };
        expect(await post(custodian.id, 'custodian-profile')).toMatchObject({ statusCode: 200,
            binding: { actionId, accountId: custodian.id, custodianAccountId: custodian.id, machineId } });
        // Home admits work for the requester. Resolving the exact profile belongs to the quota effect.
        const ownProfile = await post(requester.id, 'requester-profile');
        const otherProfile = await post(requester.id, 'custodian-profile');
        expect({ ownProfile, otherProfile }).toMatchObject({
            ownProfile: { statusCode: 200, binding: { actionId, accountId: requester.id,
                custodianAccountId: custodian.id, machineId, admittedMachineRole: 'use' } },
            otherProfile: { statusCode: 200, binding: { actionId, accountId: requester.id,
                custodianAccountId: custodian.id, machineId, admittedMachineRole: 'use' } },
        });
    } finally { try { await app.close(); } finally { await harness.close(); } }
});
