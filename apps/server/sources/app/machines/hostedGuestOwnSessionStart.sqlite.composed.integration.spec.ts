import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import type { MachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { auth } from '@/app/auth/auth';
import { resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { issueHostedRestrictedEnrollmentInTx } from '@/app/machines/managed/restrictedControllerEnrollment';
import { listMachineAccessGrantsInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { isScopedSessionLaunch } from '../../../../cli/src/daemon/spawn/scopedSessionLaunch';
import { commitDaemonLaunchSession } from '../../../../cli/src/daemon/spawn/commitDaemonLaunchSession';

/**
 * A hosted Restricted guest (Broker-funded or Home-native) belongs to its requester's own Account and
 * serves only its admitted Run. Home decides that once; the picker and the start consume it.
 */
describe('a person’s own Session start on their hosted Restricted guest', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-hosted-guest-start-', initAuth: true });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    async function enrollHostedGuest() {
        // Hosted Restricted enrollment requires an E2EE Account (hostedPresetController enrollment).
        const account = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const homeId = await getOrCreateServerIdentityId();
        const managedId = `managed-${randomUUID()}`;
        const installationId = randomUUID();
        const installationEd25519 = tweetnacl.sign.keyPair().publicKey;
        const installationXWingPk = Buffer.from(tweetnacl.randomBytes(32)).toString('base64url');
        const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId: account.id, managedId, installationId });
        // Real producer of the guest's credential, shared by the Home-native and Broker-funded completions.
        // Stand-in: the V2 binding is structural, not signed (signMachineInstallationBindingV2 in the Broker effect);
        // issuance reads only its identity fields.
        const installationBinding = { v: 1, homeId, accountId: account.id, machineId, installationId,
            installationEd25519Pk: Buffer.from(installationEd25519).toString('base64url'), installationXWingPk,
            delegation: { armingGrantId: `arm-${randomUUID()}` } } as unknown as MachineInstallationBindingV2;
        const issued = await inTx(tx => issueHostedRestrictedEnrollmentInTx(tx, { installationBinding, managedId, requestId: `run-${randomUUID()}` }));
        // Stand-in for the Machine row hostedPresetController writes at enrollment completion.
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId, signInId: issued.signInId,
            accessClass: 'restricted', installationPublicKey: Uint8Array.from(installationEd25519),
            installationXWingPublicKey: Uint8Array.from(Buffer.from(installationXWingPk, 'base64url')),
            metadata: 'sealed-metadata', dataEncryptionKey: null, active: true, lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        return { account, machineId, issued };
    }

    it('refuses the direct start at admission with the typed Run-only reason the picker also reads', async () => {
        const { account, machineId } = await enrollHostedGuest();

        const admission = await inReadSnapshot(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
            actorAccountId: account.id, machineId, actionId: 'session.spawn_new', carrier: 'select', directSessionStart: true,
            authentication: { authenticationAuthority: 'present_user' } }));
        expect(admission).toMatchObject({ kind: 'denied',
            diagnostic: { reason: 'machine_serves_run_only', requiredFact: 'admitted_run', remedy: 'start_from_run' } });

        const access = await inReadSnapshot(tx => listMachineAccessGrantsInTx(tx, { actorAccountId: account.id, machineId, includeAccessClass: true }));
        expect(access).toMatchObject({ access: { sessionStart: 'run_only' } });
    });

    it('still admits the Run and lets its requester-bootstrapped Session reach Session birth', async () => {
        const { account, machineId, issued } = await enrollHostedGuest();

        // The Run's own placement keeps the existing workflow admission.
        const workflow = await inReadSnapshot(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: account.id, machineId, purpose: 'workflow' }));
        expect(workflow).toMatchObject({ kind: 'admitted', machineId, custodianAccountId: account.id });

        // The installed bearer alone is a scoped launch; a Run-delivered Session swaps in its requester's credentials.
        expect(isScopedSessionLaunch({ token: issued.token, options: {} })).toBe(true);
        const requesterToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        expect(isScopedSessionLaunch({ token: requesterToken, options: {} })).toBe(false);
        const getOrCreateSession = vi.fn(async () => { throw new Error('reached Session creation'); });
        const outcome = await commitDaemonLaunchSession({ api: { getOrCreateSession },
            credentials: { token: requesterToken, encryption: null }, directory: '/workspace', accountSettings: {},
            options: { directory: '/workspace' } as Parameters<typeof commitDaemonLaunchSession>[0]['options'] })
            .catch(error => ({ thrown: String(error) }));
        expect(outcome).not.toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
        expect(getOrCreateSession).toHaveBeenCalled();
    });
});
