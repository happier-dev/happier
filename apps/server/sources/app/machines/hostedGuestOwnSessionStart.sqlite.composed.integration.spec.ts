import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { Server } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import type { MachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from '@/app/api/socket/externalActionDispatcher';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { issueHostedRestrictedEnrollmentInTx } from '@/app/machines/managed/restrictedControllerEnrollment';
import { listMachineAccessGrantsInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { takesMachinePoolWork } from '@/app/machines/pools/machinePoolPresetMembers';
import { db, getActivePrismaRuntime } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { isScopedSessionLaunch } from '../../../../cli/src/daemon/spawn/scopedSessionLaunch';
import { commitDaemonLaunchSession } from '../../../../cli/src/daemon/spawn/commitDaemonLaunchSession';

/**
 * A Restricted computer that a Run made for itself (Broker-funded or Home-native) belongs to its requester's own Account
 * and serves only that Run. One its person connected takes their Sessions. Home decides that once; the picker and the start consume it.
 */
describe('a person’s own Session start on their hosted Restricted guest', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-hosted-guest-start-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    async function enrollHostedGuest() {
        // Hosted Restricted enrollment requires an E2EE Account (hostedPresetController enrollment).
        const account = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const homeId = await getOrCreateServerIdentityId();
        const managedId = `managed-${randomUUID()}`;
        const installationId = randomUUID();
        const installationEd25519 = installationKeyPairFixture().publicKey;
        const installationXWingPk = Buffer.from(tweetnacl.randomBytes(32)).toString('base64url');
        const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId: account.id, managedId, installationId });
        // Real producer of the guest's credential, shared by the Home-native and Broker-funded completions.
        // Stand-in: the V2 binding is structural, not signed (signMachineInstallationBindingV2 in the Broker effect);
        // issuance reads only its identity fields.
        const installationBinding = { v: 2, homeId, accountId: account.id, machineId, installationId,
            installationMlDsa65Pk: Buffer.from(installationEd25519).toString('base64url'), installationXWingPk,
            delegation: { armingGrantId: `arm-${randomUUID()}` } } as unknown as MachineInstallationBindingV2;
        const issued = await inTx(tx => issueHostedRestrictedEnrollmentInTx(tx, { installationBinding, managedId, requestId: `run-${randomUUID()}` }));
        // Stand-in for the Machine row hostedPresetController writes at enrollment completion.
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId, signInId: issued.signInId,
            accessClass: 'restricted', installationBinding, installationMlDsa65PublicKey: Uint8Array.from(installationEd25519),
            installationXWingPublicKey: Uint8Array.from(Buffer.from(installationXWingPk, 'base64url')),
            metadata: 'sealed-metadata', dataEncryptionKey: null, active: true, lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        return { account, machineId, issued };
    }

    it('refuses the direct start at admission with the typed Run-only reason the picker also reads', async () => {
        const { account, machineId } = await enrollHostedGuest();

        const admission = await inReadSnapshot(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
            actorAccountId: account.id, machineId, actionId: 'session.spawn_new', carrier: 'select', requesterStart: { kind: 'session', signIn: 'account' },
            authentication: { authenticationAuthority: 'present_user' } }));
        expect(admission).toMatchObject({ kind: 'denied',
            diagnostic: { reason: 'machine_serves_run_only', requiredFact: 'admitted_run', remedy: 'start_from_run' } });

        const access = await inReadSnapshot(tx => listMachineAccessGrantsInTx(tx, { actorAccountId: account.id, machineId, includeAccessClass: true }));
        expect(access).toMatchObject({ access: { sessionStart: 'run_only' } });
        expect(takesMachinePoolWork(account.id, { accountId: account.id, accessClass: 'restricted' })).toBe(false);
    });

    it.each([{ made: 'connected by hand', binding: { v: 1 } }, { made: 'created with one of their computers', binding: { v: 3 } },
        { made: 'created on a plain Account', binding: undefined }])('places the start on a Restricted computer $made like a guest\'s', async ({ binding }) => {
        const { account, machineId } = await enrollHostedGuest();
        await db.machine.update({ where: { id: machineId }, data: { installationBinding: binding ?? getActivePrismaRuntime().DbNull } });

        const admit = (signIn: 'account' | 'terminal') => inReadSnapshot(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
            actorAccountId: account.id, machineId, actionId: 'session.spawn_new', carrier: 'select', requesterStart: { kind: 'session', signIn },
            authentication: { authenticationAuthority: signIn === 'account' ? 'present_user' : 'account_automation' } }));
        expect(await admit('account')).toMatchObject({ kind: 'admitted', custodianAccountId: account.id, requesterStart: { placement: 'scoped' } });
        // A paired terminal seals nothing for that computer, there as for a guest.
        expect(await admit('terminal')).not.toHaveProperty('requesterStart');
        const access = await inReadSnapshot(tx => listMachineAccessGrantsInTx(tx, { actorAccountId: account.id, machineId, includeAccessClass: true }));
        expect(access).toMatchObject({ access: { sessionStart: 'scoped' } });
        // A Pool still gives it no work of its own accord.
        expect(takesMachinePoolWork(account.id, { accountId: account.id, accessClass: 'restricted' })).toBe(false);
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
    it('gives a paired CLI terminal’s start the same typed Run-only refusal at the select route', async () => {
        const { account, machineId } = await enrollHostedGuest();
        // The daemon transport is the system boundary; Home's route, admission and refusal run for real.
        const forwarded: unknown[] = [];
        const forwardRpc = (async (request: unknown) => {
            forwarded.push(request);
            return { ok: false, error: 'daemon_boundary', errorCode: 'daemon_boundary' };
        }) as unknown as ExternalActionForwardRpcCall;
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io: { to: () => ({ emit: () => undefined }) } as unknown as Server, forwardRpc }) });
        try {
            // An E2EE Account's CLI start is a sealed V2 envelope; Home sees only its non-content target.
            const mint = (token: string) => app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId, envelope: { v: 2, requestId: randomUUID(),
                    target: { kind: 'machine', machineId }, payload: { t: 'encrypted', c: 'sealed-session-start' } } } });
            const runOnly = { code: 'target_unavailable',
                diagnostic: { reason: 'machine_serves_run_only', requiredFact: 'admitted_run', remedy: 'start_from_run' } };
            // The paired terminal signs in from the person's own laptop, which Home names as the drive caller.
            const laptopSignIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: 'terminal' } });
            await db.machine.create({ data: { id: randomUUID(), accountId: account.id, signInId: laptopSignIn.id, active: true,
                installationId: randomUUID(), installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey),
                metadata: 'sealed-metadata', dataEncryptionKey: null, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const terminal = await auth.createToken(account.id, undefined,
                { signIn: { existing: laptopSignIn.id }, kind: 'terminal', authority: 'account_automation' });
            const appToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const refusals = [await mint(terminal), await mint(appToken)];
            expect(refusals.map(response => ({ status: response.statusCode, body: response.json() })))
                .toMatchObject([{ status: 409, body: runOnly }, { status: 409, body: runOnly }]);
            expect(forwarded).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it('still admits a paired terminal’s start on another person’s Restricted Machine, keeping its custody path', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            accessClass: 'restricted', installationId: randomUUID(),
            installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            dataEncryptionKey: Uint8Array.from(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
                requesterExecutionIsolation: { protocolVersions: [1] },
                externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const admit = (signIn: 'account' | 'terminal') => inReadSnapshot(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
            actorAccountId: requester.id, machineId: machine.id, actionId: 'session.spawn_new', carrier: 'select', requesterStart: { kind: 'session', signIn },
            authentication: { authenticationAuthority: signIn === 'account' ? 'present_user' : 'account_automation' } }));

        const terminal = await admit('terminal');
        expect(terminal).toMatchObject({ kind: 'admitted', custodianAccountId: owner.id });
        // Only an Account sign-in is placed on another person's installation.
        expect(terminal).not.toHaveProperty('requesterStart');
        expect(await admit('account')).toMatchObject({ kind: 'admitted', custodianAccountId: owner.id,
            requesterStart: { placement: 'scoped' } });
    });
});
