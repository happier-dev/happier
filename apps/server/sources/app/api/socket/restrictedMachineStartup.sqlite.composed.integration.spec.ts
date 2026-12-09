import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';

import { auth } from '@/app/auth/auth';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { ApiClient } from '../../../../../cli/src/api/api';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { encrypt } from '../../../../../cli/src/api/encryption';
import { ensureMachineRegistered } from '../../../../../cli/src/api/machine/ensureMachineRegistered';
import { readInstallationXWingPublicKey } from '../../../../../cli/src/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '../../../../../cli/src/daemon/identity/store';
import { updateMachineRegistration } from '../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { recordPairedInstallationBinding } from '../../../../../cli/src/daemon/machineIdentity/pairedInstallationBinding';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';

it('opens its own Restricted Machine during CLI startup and refuses a sibling at the CLI and Home', async () => {
    const homeId = 'srv_restricted_startup';
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'restricted-machine-startup-',
        initAuth: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
    });
    try {
        await withConfiguredDaemonTestHome({ prefix: 'restricted-cli-startup-' }, async () => {
            const account = await db.account.create({ data: { encryptionMode: 'e2ee' } });
            const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: 'terminal' } });
            const installation = await readOrCreateInstallationIdentity();
            const machineId = randomUUID();
            const scope = { v: 1 as const, homeId, machineId, installationId: installation.installationId };
            const token = await auth.createToken(account.id, { restrictedMachine: scope }, {
                signIn: { existing: signIn.id }, kind: 'restricted_machine', authority: 'account_automation',
            });
            const expected = {
                ...scope, accountId: account.id,
                installationEd25519Pk: installation.publicKey,
                installationXWingPk: await readInstallationXWingPublicKey(installation),
            };
            const recoverySecret = randomBytes(32);
            const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
            const accountMlDsa65Pk = encodeBase64(accountMlDsa65PublicKey, 'base64url');
            const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
            if (!binding) throw new Error('Expected a signed installation binding');
            const dataKey = new Uint8Array(randomBytes(32));
            const envelope = await sealMachineInstallationDataKeyEnvelopeV1({
                dataKey, binding, expected, accountMlDsa65Pk, scope: { purpose: 'machine' }, randomBytes,
            });
            if (!envelope) throw new Error('Expected the installation key envelope');
            const metadata = { host: 'restricted-fixture', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' };
            const daemonState = { status: 'running' as const };
            await db.machine.create({ data: {
                id: machineId, accountId: account.id, signInId: signIn.id, accessClass: 'restricted',
                installationId: installation.installationId,
                installationPublicKey: Uint8Array.from(decodeBase64(expected.installationEd25519Pk, 'base64url')),
                installationXWingPublicKey: Uint8Array.from(decodeBase64(expected.installationXWingPk, 'base64url')),
                installationBinding: binding, installationDataEncryptionKey: Uint8Array.from(envelope),
                metadata: encodeBase64(encrypt(dataKey, 'dataKey', metadata)), metadataVersion: 1,
                daemonState: encodeBase64(encrypt(dataKey, 'dataKey', daemonState)), daemonStateVersion: 1,
            } });
            const sibling = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: 'encrypted' } });
            expect(await recordPairedInstallationBinding({ binding, token, homeServerIdentityId: homeId, accountMlDsa65PublicKey })).toBe(true);
            await updateMachineRegistration(current => ({ ...current, accountId: account.id, machineId, confirmedByServer: true }));

            const app = createAuthenticatedTestApp({ authentication: 'real' });
            machinesRoutes(app);
            try {
                const origin = await app.listen({ port: 0, host: '127.0.0.1' });
                await runWithServerHttpBaseUrl(origin, async () => {
                    const api = await ApiClient.create({ token, encryption: null });
                    await expect(ensureMachineRegistered({ api, machineId, metadata })).resolves.toMatchObject({
                        machineId, didRotateMachineId: false,
                        machine: { metadata, daemonState, encryptionMode: 'e2ee', encryptionKey: dataKey },
                    });
                    await expect(api.getMachine(sibling.id)).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
                });
                for (const suffix of ['', '/installation-data-key']) {
                    const response = await app.inject({
                        method: 'GET', url: `/v1/machines/${sibling.id}${suffix}`, headers: { authorization: `Bearer ${token}` },
                    });
                    expect(response.statusCode).toBe(403);
                    expect(response.json()).toEqual({ error: 'present_user_required' });
                }
            } finally {
                await app.close();
            }
        });
    } finally {
        await harness.close();
    }
}, 120_000);
