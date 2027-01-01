import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { RestrictedArmingDelegationV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    MachineInstallationBindingV2Schema,
    computeMachineInstallationPairingAccountDigestV1,
    readVerifiedMachineInstallationPairingCandidateV1,
    signMachineInstallationBindingV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

const HOME_ID = 'srv_cliBindingFixture';

function jwt(sub: string): string {
    const encode = (value: object) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
    return [encode({ alg: 'none', typ: 'JWT' }), encode({ sub }), ''].join('.');
}

async function setup(registration?: object) {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-paired-binding-'));
    process.env.HAPPIER_HOME_DIR = homeDir;
    process.env.HAPPIER_ACTIVE_SERVER_ID = 'cloud';
    writeFileSync(join(homeDir, 'settings.json'), JSON.stringify({
        schemaVersion: 6, onboardingCompleted: true, activeServerId: 'cloud',
        servers: { cloud: { id: 'cloud', name: 'cloud', serverUrl: 'https://api.happier.dev', webappUrl: 'https://app.happier.dev',
            createdAt: 0, updatedAt: 0, lastUsedAt: 0 } },
    }), 'utf8');
    vi.resetModules();
    const store = await import('./machineRegistrationStore');
    if (registration) await store.updateMachineRegistration(() => registration);
    return {
        store,
        paired: await import('./pairedInstallationBinding'),
        registrationIdentity: await import('./resolveMachineRegistrationIdentity'),
    };
}

async function approve(candidate: unknown, pairingSecret: Uint8Array, terminalPublicKey: Uint8Array, accountId: string) {
    const recoverySecret = new Uint8Array(32).fill(21);
    const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))).toString('base64url');
    const payload = readVerifiedMachineInstallationPairingCandidateV1({ candidate, pairingSecret, terminalPublicKey, homeId: HOME_ID, accountId });
    if (!payload) throw new Error('candidate did not verify');
    return await signMachineInstallationBindingV1({
        payload, recoverySecret, accountMlDsa65Pk, randomBytes: length => new Uint8Array(randomBytes(length)),
    });
}

describe('paired installation binding', () => {
    const previous = { home: process.env.HAPPIER_HOME_DIR, server: process.env.HAPPIER_ACTIVE_SERVER_ID };
    afterEach(() => {
        if (previous.home === undefined) delete process.env.HAPPIER_HOME_DIR; else process.env.HAPPIER_HOME_DIR = previous.home;
        if (previous.server === undefined) delete process.env.HAPPIER_ACTIVE_SERVER_ID; else process.env.HAPPIER_ACTIVE_SERVER_ID = previous.server;
        vi.resetModules();
    });

    it('offers this installation in the pairing transcript and presents the approved binding at registration', async () => {
        const { store, paired, registrationIdentity } = await setup();
        const pairingSecret = new Uint8Array(randomBytes(32));
        const terminalPublicKey = new Uint8Array(randomBytes(32));
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, 'account-1');

        expect(await paired.recordPairedInstallationBinding({ binding, token: jwt('account-1'), homeServerIdentityId: HOME_ID })).toBe(true);
        const { machineId } = await store.ensureLocalMachineId({ accountId: 'account-1' });
        expect(machineId).toBe(binding!.machineId);
        const identity = await registrationIdentity.resolveMachineRegistrationIdentity({ row: null, machineId, token: jwt('account-1') });
        expect(identity.installationBinding).toEqual(binding);
        expect(identity.installationXWingPublicKey).toBe(binding!.installationXWingPk);
    });

    it('keeps the Machine id of the Account it last used on this Home', async () => {
        const { store, paired } = await setup({ machineId: 'machine-kept', accountId: 'account-1', machineIdByAccountId: { 'account-1': 'machine-kept' } });
        const pairingSecret = new Uint8Array(randomBytes(32));
        const terminalPublicKey = new Uint8Array(randomBytes(32));
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        expect(candidate.previousAccount).toEqual({
            accountDigest: computeMachineInstallationPairingAccountDigestV1(HOME_ID, 'account-1'), machineId: 'machine-kept',
        });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, 'account-1');
        expect(binding!.machineId).toBe('machine-kept');
        expect(await paired.recordPairedInstallationBinding({ binding, token: jwt('account-1'), homeServerIdentityId: HOME_ID })).toBe(true);
        expect((await store.ensureLocalMachineId({ accountId: 'account-1' })).machineId).toBe('machine-kept');
    });

    it('uses the newly approved Machine id when pairing an Account used earlier on this Home', async () => {
        const { store, paired, registrationIdentity } = await setup({
            machineId: 'machine-current', accountId: 'account-current',
            machineIdByAccountId: { 'account-current': 'machine-current', 'account-earlier': 'machine-earlier' },
        });
        const pairingSecret = new Uint8Array(randomBytes(32));
        const terminalPublicKey = new Uint8Array(randomBytes(32));
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, 'account-earlier');
        const token = jwt('account-earlier');

        expect(await paired.recordPairedInstallationBinding({ binding, token, homeServerIdentityId: HOME_ID })).toBe(true);
        const { machineId } = await store.ensureLocalMachineId({ accountId: 'account-earlier' });
        expect(machineId).toBe(binding?.machineId);
        expect((await registrationIdentity.resolveMachineRegistrationIdentity({ row: null, machineId, token })).installationBinding).toEqual(binding);
        expect(await store.readMachineRegistration()).toMatchObject({ machineIdByAccountId: { 'account-current': 'machine-current' } });
    });

    it('records nothing for a binding of another Account, Home or installation', async () => {
        const { paired, registrationIdentity, store } = await setup();
        const pairingSecret = new Uint8Array(randomBytes(32));
        const terminalPublicKey = new Uint8Array(randomBytes(32));
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, 'account-1');
        expect(await paired.recordPairedInstallationBinding({ binding, token: jwt('account-2'), homeServerIdentityId: HOME_ID })).toBe(false);
        expect(await paired.recordPairedInstallationBinding({ binding, token: jwt('account-1'), homeServerIdentityId: 'srv_otherHome' })).toBe(false);
        expect(await paired.recordPairedInstallationBinding({
            binding: { ...binding, installationId: 'installation-elsewhere' }, token: jwt('account-1'), homeServerIdentityId: HOME_ID,
        })).toBe(false);
        const { machineId } = await store.ensureLocalMachineId({ accountId: 'account-1' });
        const identity = await registrationIdentity.resolveMachineRegistrationIdentity({ row: null, machineId, token: jwt('account-1') });
        expect(identity.installationBinding).toBeUndefined();
    });

    it('stores the authenticated pairing key only with a matching Account-signed installation binding', async () => {
        const { paired, store } = await setup();
        const pairingSecret = randomBytes(32);
        const terminalPublicKey = randomBytes(32);
        const accountId = 'account-1';
        const token = jwt(accountId);
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, accountId);
        const record = { binding, token, homeServerIdentityId: HOME_ID };
        const keyForSecret = (byte: number) => deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(new Uint8Array(32).fill(byte)));

        expect(await paired.recordPairedInstallationBinding({ ...record, accountMlDsa65PublicKey: await keyForSecret(22) })).toBe(false);
        expect(Object.keys((await store.readMachineRegistration()).installationBindingByMachineId ?? {})).toHaveLength(0);
        const pin = await keyForSecret(21);
        expect(await paired.recordPairedInstallationBinding({ ...record, accountMlDsa65PublicKey: pin })).toBe(true);
        const { machineId } = await store.ensureLocalMachineId({ accountId });
        expect(await paired.readPairedAccountSigningKey({ machineId, accountId, homeId: HOME_ID })).toBe(Buffer.from(pin).toString('base64url'));
        if (!binding) throw new Error('Expected the fixture binding');
        await paired.forgetStalePairedInstallationBinding(binding);
        expect(await paired.readPairedAccountSigningKey({ machineId, accountId, homeId: HOME_ID })).toBeUndefined();
    });

    it('receives content without a signature only on a Full Machine, and never past one that does not match', async () => {
        const accountId = 'account-1';
        const machineId = 'machine-1';
        const { paired, store } = await setup({ accountId, machineId, confirmedByServer: true });
        const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
        const { installationId } = await readOrCreateInstallationIdentity();
        const scope = { v: 1 as const, homeId: HOME_ID, machineId, installationId };
        const claims = { sub: accountId, sid: 'installed-sign-in', restrictedMachine: scope,
            provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } };
        const restricted = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
        const full = jwt(accountId);
        const read = async (token: string, over = {}) =>
            (await paired.readConfirmedRestrictedMachineInstallation({ scope: { ...scope, ...over }, token }))?.installation.installationId;

        expect(await read(full)).toBe(installationId);
        expect(await read(restricted)).toBeUndefined();
        expect(await read(full, { installationId: 'installation-elsewhere' })).toBeUndefined();
        expect(await read(jwt('account-2'))).toBeUndefined();

        const pairingSecret = new Uint8Array(randomBytes(32));
        const terminalPublicKey = new Uint8Array(randomBytes(32));
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, accountId);
        const keyForSecret = (byte: number) => deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(new Uint8Array(32).fill(byte)));
        expect(await paired.recordPairedInstallationBinding({ binding, token: full, homeServerIdentityId: HOME_ID,
            accountMlDsa65PublicKey: await keyForSecret(21) })).toBe(true);
        expect([await read(full), await read(restricted)]).toEqual([installationId, installationId]);
        await store.updateMachineRegistration(async current => ({ ...current,
            accountMlDsa65PkByMachineId: { [machineId]: Buffer.from(await keyForSecret(22)).toString('base64url') } }));
        expect([await read(full), await read(restricted)]).toEqual([undefined, undefined]);
    });

    it('returns the installation keys and registered binding for a hosted first start', async () => {
        const accountId = 'account-1';
        const machineId = 'machine-1';
        const { paired, store } = await setup({ accountId, machineId, confirmedByServer: true });
        const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
        const { readInstallationXWingPublicKey } = await import('@/daemon/identity/readInstallationXWingPublicKey');
        const installation = await readOrCreateInstallationIdentity();
        const installationPublicFacts = { installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation),
            installationXWingPk: await readInstallationXWingPublicKey(installation) };
        const scope = { v: 1 as const, homeId: HOME_ID, machineId, installationId: installation.installationId,
            managedEnrollment: { managedId: 'managed-1', requestId: 'run-1' } };
        const claims = { sub: accountId, sid: 'hosted-enrollment', restrictedMachine: scope,
            provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } };
        const token = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
        const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(
            deriveAccountSigningSeedV2(new Uint8Array(32).fill(21)))).toString('base64url');
        const signature = Buffer.alloc(3309, 1).toString('base64url');
        const delegation = RestrictedArmingDelegationV1Schema.parse({ v: 1, homeId: HOME_ID, accountId,
            automationId: 'automation-1', templateVersion: 1, armingGrantId: randomUUID(), resources: [], presetId: 'preset-1',
            capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'home', keyId: 'home-key', mlDsa65Pk: accountMlDsa65Pk },
            accountSignature: signature });
        const binding = MachineInstallationBindingV2Schema.parse({ homeId: HOME_ID, accountId, machineId,
            installationId: installation.installationId, ...installationPublicFacts, v: 2, delegation, delegateSignature: signature });
        await store.updateMachineRegistration(current => ({ ...current,
            installationBindingByMachineId: { [machineId]: binding }, accountMlDsa65PkByMachineId: { [machineId]: accountMlDsa65Pk } }));

        expect(await paired.readConfirmedRestrictedMachineInstallation({ scope, token }))
            .toEqual({ accountId, installation, hostedDelegation: delegation, hostedInstallationBinding: binding, installationPublicFacts });
    });

    it('drops the prior binding when a successful pairing supplies no binding', async () => {
        const { paired, registrationIdentity, store } = await setup();
        const pairingSecret = new Uint8Array(randomBytes(32));
        const terminalPublicKey = new Uint8Array(randomBytes(32));
        const accountId = 'account-1';
        const token = jwt(accountId);
        const candidate = await paired.buildTerminalInstallationBindingCandidate({ pairingSecret, terminalPublicKey, homeServerIdentityId: HOME_ID });
        const binding = await approve(candidate, pairingSecret, terminalPublicKey, accountId);
        await paired.recordPairedInstallationBinding({ binding, token, homeServerIdentityId: HOME_ID });
        const { machineId } = await store.ensureLocalMachineId({ accountId });
        expect((await registrationIdentity.resolveMachineRegistrationIdentity({ row: null, machineId, token })).installationBinding).toEqual(binding);

        await paired.recordPairedInstallationBinding({ binding: undefined, token, homeServerIdentityId: HOME_ID });

        expect((await registrationIdentity.resolveMachineRegistrationIdentity({ row: null, machineId, token })).installationBinding).toBeUndefined();
    });
});
