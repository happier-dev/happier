import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { BrokerRentalStartV1Schema, brokerRentalOperandContext, deriveHomeBrokerRentalManagedIdV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { createBrokerRentalReceiptSigningInputV1, type BrokerRentalReceiptV1 } from '@happier-dev/protocol/broker/brokerRentalReceiptV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { prepareInstalledBrokerEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { AppConfig } from '@/sync/runtime/appConfig';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { deriveManagedRestrictedMachineIdV1, ManagedBrokerRentalEnrollmentActionV1Schema,
    openManagedSealedBootstrapRegistrationV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedAcquireInputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

const config = vi.hoisted(() => ({ pin: undefined as AppConfig['happierCloudBrokerPin'] }));
vi.mock('@/sync/runtime/appConfig', async original => {
    const module = await original<typeof import('@/sync/runtime/appConfig')>();
    return { ...module, loadAppConfig: () => ({ ...module.loadAppConfig(), happierCloudBrokerPin: config.pin }) };
});
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const homeId = 'srv_broker-rental';
const homeOrigin = 'https://rental.example';
const brokerId = 'test-broker';
const accountId = 'renter';
const operationId = '40389549-496e-4946-9290-e2fe48c2fdec';
const randomBytes = (length: number) => new Uint8Array(length).fill(41);

const installationXWingSeed = new Uint8Array(32).fill(25);

function app(id: string, seed: number, signInId?: string) {
    return { homeId, accountId: id, isCurrent: () => true, encryptionMode: 'e2ee' as const,
        credentials: { token: createAccountTokenForTests(id, { currentAccount: true, signInId }),
            secret: encodeBase64(new Uint8Array(32).fill(seed), 'base64url') } };
}

const sshPreset = { provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' },
    schemaVersion: 1, choices: { image: 'chosen-image', region: 'fsn1', size: 'cx23' } };

async function start(presetLaunch?: typeof sshPreset, approval: 'exact' | 'different' | 'own' = 'exact', plain = false) {
    const { prepareInstalledUiBrokerRentalStart } = await import('./brokerRentalAccountStart');
    const recipient = await createXWingDraft11Recipient(installationXWingSeed);
    const wrappingKey = { keyId: 'broker-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') };
    const receiptSeed = new Uint8Array(32).fill(67);
    const pin = { homeId, homeOrigin, brokerId, wrappingKey, proofLifetimeMs: 55_000,
        rentalReceiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url') };
    const home = HomeConnectionDescriptorV1Schema.parse({
        v: 1, revision: 1, homeServerIdentityId: homeId, canonicalServerUrl: homeOrigin, endpoints: [{ kind: 'https', url: homeOrigin }],
    });
    const teamId = plain ? 'team-plain-rental' : undefined;
    const entries = await Promise.all(['boat', 'rail'].map(async (providerId, index) => {
        const enrollment = await prepareInstalledBrokerEntry(approval === 'own' ? app(accountId, 17) : app('operator', 38), {
            brokerId, wrappingKey,
            entry: { entryId: `d2a3d8e1-f208-4c7a-b32b-d924d08f8e9${index}`, entryVersion: 1,
                ref: { service: { pluginId: 'happier.machine.boat', localId: 'boat-account' }, accountId: 'operator-boat' },
                authenticationModeId: 'token', destination: null, settings: { ...(teamId ? { rentalTeamId: teamId } : {}),
                    rental: { authority: teamId ? 'team' : 'operator',
                    ...(presetLaunch && approval !== 'own' ? { presetLaunches: [{ size: 'small',
                        digest: computeCanonicalDomainSeparatedDigest('happier:broker:rental-preset-launch:v1', [
                            createCanonicalJsonSigningInput(approval === 'different' ? { ...presetLaunch, choices: { ...presetLaunch.choices, image: 'owner-image' } } : presetLaunch),
                        ]) }] } : {}),
                    provider: { id: providerId, state: 'active', provider: presetLaunch?.provider ?? { pluginId: 'happier.machine.boat', localId: 'boat' },
                        allowedSizes: ['small'] }, maxStorageMs: 300_000 } } },
            secret: { credentialValues: { token: 'operator-token' }, configurationValues: {} },
        });
        if (!enrollment) throw new Error('Operator entry failed');
        return { providerId, sizes: ['small' as const], entryDigest: enrollment.entryDigest, signedTerms: enrollment.signedEntry };
    }));
    const first = plain ? {
        ...app(accountId, 17), encryptionMode: 'plain' as const,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
    } : app(accountId, 17);
    if (plain) {
        const { withInstalledBrokerJobSigningSeed } = await import('@/sync/ops/actions/actionAccountAutomationArming');
        await withInstalledBrokerJobSigningSeed(first, true, async () => {});
    }
    const job = await prepareInstalledUiBrokerRentalStart(first, { pin, home, providers: [...entries, { providerId: 'direct', sizes: ['small'] }], presetLaunch,
        operationId, ...(!plain ? { renterEncryptionPublicKey: wrappingKey.publicKey } : {}), funding: { kind: 'home', size: 'small', ...(teamId ? { teamId } : {}) } });
    if (!job) throw new Error('Rental Start was not signed');
    const body = BrokerRentalStartV1Schema.parse(job.input);
    expect(body.renterEncryptionPublicKey).toBe(plain ? undefined : wrappingKey.publicKey);
    const opened = await openXWingBoxV1WithPortableKem({
        envelope: decodeBase64(body.sealedOperand.ciphertext, 'base64url'),
        recipient, purpose: 'private-deployment-broker',
        context: brokerRentalOperandContext(operationId, wrappingKey.keyId),
    });
    if (!opened) throw new Error('Broker could not open credential operand');
    const operand = JSON.parse(new TextDecoder().decode(opened));
    const managedId = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, operationId, 0);
    const installation = { installationId: 'test-installation',
        installationMlDsa65Pk: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(51)).publicKey, 'base64url'),
        installationXWingPk: encodeBase64(recipient.publicKey, 'base64url') };
    const receipt: BrokerRentalReceiptV1 = { v: 1, homeId, brokerId, operationId, managedId, entryDigest: entries[0]!.entryDigest,
        size: 'small', retention: { kind: 'computer', storageMs: 300_000 }, installation };
    const answer = async (value: BrokerRentalReceiptV1, seed: Uint8Array) => {
        const signature = encodeBase64(await signAccountMlDsa65(createBrokerRentalReceiptSigningInputV1(value), seed, randomBytes), 'base64url');
        return sealBrokerAnswerV1(decodeBase64(operand.answerKey, 'base64url'), operationId, 'rental-start',
            { receipt: value, signature }, randomBytes);
    };
    return { job, pin, body, entries, receipt, answer, receiptSeed, managedId, operand };
}

describe('person-pressed Broker rental', () => {
    it('signs the Plain Team renter and leaves the encryption key out of the signed Start', async () => {
        const { Platform } = await import('react-native');
        const previousPlatform = Platform.OS;
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        Object.defineProperty(Platform, 'OS', { value: 'web' });
        onTestFinished(() => {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', { value: previousPlatform });
        });
        const { job, body } = await start(undefined, 'exact', true);
        expect(job.press.request.requester).toEqual({ accountId, sessionId: null });
        expect(body.funding.teamId).toBe('team-plain-rental');
        expect(body).not.toHaveProperty('renterEncryptionPublicKey');
    });

    it('refuses a Plain Preset for an encrypted rental before sending Start', async () => {
        const { restoreServerAccountForTest, configureConnectedServerSocketBoundary } =
            await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { executeUiManagedAccountAcquire } = await import('./managedMachineAccountAcquire');
        const { job, body } = await start();
        const preset = createPlainManagedMachinePresetFixture({
            id: 'my-preset', homeId, revision: 1, name: 'Reported Plain', launch: { ...sshPreset, name: 'Reported Plain' }, owner: { kind: 'account', accountId },
        });
        const actor = app(accountId, 17);
        const secret = decodeBase64(actor.credentials.secret, 'base64url');
        const { projection } = await makeSignedAccountResourceRecipient({ accountId, homeId, recoverySecret: secret,
            pqSigningSeed: deriveAccountSigningSeedV2(secret) });
        const currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), ...projection };
        const admissions: string[] = [];
        const connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId,
            credentials: actor.credentials, configureSocket: configureConnectedServerSocketBoundary,
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
                if (path === '/v1/machines/managed/controller/admit') {
                    admissions.push(path);
                    return Response.json({ code: 'provider_unavailable' }, { status: 503 });
                }
                return null;
            },
        });
        onTestFinished(() => connection.dispose());
        const account = await captureLazyActionAccountContext(connection.serverId);
        onTestFinished(() => account.dispose());
        const input = ManagedAcquireInputV1Schema.parse({
            selection: { kind: 'preset', homeId, id: preset.id, revision: preset.revision },
            homeFunding: body.funding, brokerRental: job,
        });
        const outcome = await executeUiManagedAccountAcquire({ account, requestId: operationId, presetSnapshot: preset, input,
            context: { surface: 'ui', authority: 'present_user' },
        }).catch((error: unknown) => error);
        expect({ outcome, admissions }).toEqual({
            outcome: expect.objectContaining({ code: 'account_mode_mismatch' }), admissions: [],
        });
    });

    it('sends the owner-approved preset choices only in the sealed operand of the signed rental', async () => {
        const { job, body, operand } = await start(sshPreset);
        expect(body.entries.every(entry => entry.presetLaunchDigest?.length === 43)).toBe(true);
        expect(operand.presetLaunch).toEqual(sshPreset);
        expect(JSON.stringify(job)).not.toContain('chosen-image');
    });

    it('uses the renter’s signature to authorize preset choices on their own Account entry', async () => {
        const { body, operand } = await start(sshPreset, 'own');
        expect(body.entries.every(entry => entry.presetLaunchDigest?.length === 43)).toBe(true);
        expect(operand.presetLaunch).toEqual(sshPreset);
    });

    it('refuses a shared entry when the chosen image differs from the signed terms', async () => {
        await expect(start(sshPreset, 'different')).rejects.toThrow('Rental Start was not signed');
    });

    it('signs the provider prefix in Home order and resumes from a different App of the renter', async () => {
        const { openInstalledUiBrokerRentalReceipt } = await import('./brokerRentalAccountStart');
        const { job, pin, body, entries, receipt, answer, receiptSeed, managedId } = await start();
        expect(job.press.request.requester).toEqual({ accountId, sessionId: null });
        expect(body.entries).toEqual(entries.map(({ providerId, entryDigest }) => ({ providerId, entryDigest })));
        expect(body.retention).toEqual(receipt.retention);
        const secondApp = app(accountId, 17);
        const sealedAnswer = await answer(receipt, receiptSeed);
        await expect(openInstalledUiBrokerRentalReceipt(secondApp, { pin, job, sealedAnswer, managedId })).resolves.toEqual(receipt);
        await expect(openInstalledUiBrokerRentalReceipt(app('different-account', 17), { pin, job, sealedAnswer, managedId })).resolves.toBeNull();
    });

    it.each(['other signer', 'other Home', 'other operation'])('rejects a receipt for %s before it becomes a sign-in recipient', async wrong => {
        const { openInstalledUiBrokerRentalReceipt } = await import('./brokerRentalAccountStart');
        const { job, pin, receipt, answer, receiptSeed, managedId } = await start();
        const value = wrong === 'other Home' ? { ...receipt, homeId: 'srv_other-home' }
            : wrong === 'other operation' ? { ...receipt, operationId: '321f9806-31cf-4ba7-8239-7f80055a244e' } : receipt;
        const sealedAnswer = await answer(value, wrong === 'other signer' ? new Uint8Array(32).fill(23) : receiptSeed);
        await expect(openInstalledUiBrokerRentalReceipt(app(accountId, 17), { pin, job, sealedAnswer, managedId })).resolves.toBeNull();
    });
});


it('sends Computer sign-in only to the same installation verified by a second App', async () => {
    const { restoreServerAccountForTest, configureConnectedServerSocketBoundary } =
        await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { settleUiBrokerRentalEnrollment } = await import('./brokerRentalAccountEnrollment');
    const { pin, managedId, job, receipt, answer, receiptSeed } = await start();
    const secondApp = app(accountId, 17, 'second-app-sign-in');
    const secret = decodeBase64(secondApp.credentials.secret, 'base64url');
    const { projection } = await makeSignedAccountResourceRecipient({ accountId, homeId, recoverySecret: secret,
        pqSigningSeed: deriveAccountSigningSeedV2(secret) });
    const currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), ...projection };
    const machineId = deriveManagedRestrictedMachineIdV1({ accountId, homeId, managedId, installationId: receipt.installation.installationId });
    const machine = { id: managedId, homeId, custodianAccountId: accountId, intentRevision: 1, allocation: 'bound',
        creationRequestId: operationId, creationState: 'active', desired: 'start', desiredWhen: 'now',
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, homeStop: true,
        preset: { id: 'my-preset', revision: 1, contentEncryptionMode: 'e2ee' } };
    let sealedAnswer = await answer(receipt, new Uint8Array(32).fill(23));
    const signIns: string[] = [];
    let selfBinding: string | undefined;
    let oldGuest = true;
    let registeredInstallation: 'wrong' | 'expected' | undefined = 'wrong';
    const expiresAt = Date.now() + 60_000;
    const connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId,
        credentials: secondApp.credentials, configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            switch (new URL(String(url)).pathname) {
                case '/v1/features': return Response.json(createRootLayoutFeaturesResponse());
                case '/v1/account/encryption/currentness': return Response.json(currentness);
                case managedMachineActionEndpointPathV1(MANAGED_GET_ACTION_ID_V1): return Response.json({
                    machine: { ...machine, ...(registeredInstallation ? { enrolledMachineId: machineId } : {}) },
                    presetContent: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40)) }, recipientEnvelope: null },
                    brokerRental: { job, answer: { managedId, endsAt: null, sealedAnswer } } });
                case `/v1/machines/${machineId}`: {
                    if (!registeredInstallation) return new Response(null, { status: 404 });
                    const row = createPlainMachineRowFixture({ id: machineId, accountId });
                    if (registeredInstallation === 'wrong') return Response.json({ machine: { ...row, installationId: 'other-installation' } });
                    return Response.json({ machine: { ...row, installationId: receipt.installation.installationId,
                        installationMlDsa65PublicKey: receipt.installation.installationMlDsa65Pk,
                        installationXWingPublicKey: receipt.installation.installationXWingPk, installationKeySelfBindingV1: selfBinding } });
                }
                case '/v1/machines/managed/controller/enrollment-context': {
                    const { brokerRentalEnrollment } = ManagedBrokerRentalEnrollmentActionV1Schema.parse(JSON.parse(String(init?.body)));
                    if (brokerRentalEnrollment.kind === 'issue') {
                        selfBinding = brokerRentalEnrollment.installationKeySelfBindingV1;
                        const token = 'one-use-sign-in-' + (signIns.length + 1);
                        signIns.push(token);
                        return Response.json({ token, expiresAt });
                    }
                    if (brokerRentalEnrollment.kind !== 'complete') throw new Error('Expected a sealed registration');
                    const registration = await openManagedSealedBootstrapRegistrationV1({
                        registration: brokerRentalEnrollment.registration, recipientXWingSeed: installationXWingSeed,
                    });
                    if (registration?.kind !== 'account-machine' || registration.token !== signIns.at(-1) || registeredInstallation) {
                        return Response.json({ code: 'enrollment_retired' }, { status: 409 });
                    }
                    const verified = await verifyMachineInstallationBindingV1({ binding: registration.installationBinding,
                        expected: { v: 1, homeId, accountId, machineId, ...receipt.installation }, accountMlDsa65Pk: registration.accountMlDsa65Pk });
                    if (!verified) return Response.json({ code: 'resource_mismatch' }, { status: 409 });
                    if (oldGuest) return Response.json({ code: 'machine_registration_unconfirmed' }, { status: 409 });
                    registeredInstallation = 'expected';
                    return Response.json({ state: 'completed' });
                }
                default: return null;
            }
        } });
    onTestFinished(() => connection.dispose());
    config.pin = { v: 1, homeId, homeOrigin, brokerId, wrappingKey: pin.wrappingKey, rentalReceiptPublicKey: pin.rentalReceiptPublicKey };
    onTestFinished(() => { config.pin = undefined; });
    const account = await captureLazyActionAccountContext(connection.serverId);
    onTestFinished(() => account.dispose());
    await expect(settleUiBrokerRentalEnrollment({ account, managedId })).rejects.toMatchObject({ code: 'resource_mismatch' });
    sealedAnswer = await answer({ ...receipt, homeId: 'srv_other-home' }, receiptSeed);
    await expect(settleUiBrokerRentalEnrollment({ account, managedId })).rejects.toMatchObject({ code: 'resource_mismatch' });
    sealedAnswer = await answer(receipt, receiptSeed);
    await expect(settleUiBrokerRentalEnrollment({ account, managedId })).rejects.toMatchObject({ code: 'resource_mismatch' });
    expect(signIns).toEqual([]);

    registeredInstallation = undefined;
    await expect(settleUiBrokerRentalEnrollment({ account, managedId })).rejects.toMatchObject({
        code: 'machine_registration_unconfirmed', status: 409,
    });
    expect(registeredInstallation).toBeUndefined();
    oldGuest = false;
    const secondCapture = await captureLazyActionAccountContext(connection.serverId);
    onTestFinished(() => secondCapture.dispose());
    await expect(Promise.all([
        settleUiBrokerRentalEnrollment({ account, managedId, operationId }),
        settleUiBrokerRentalEnrollment({ account: secondCapture, managedId }),
    ])).resolves.toEqual([{ kind: 'ready', machineId }, { kind: 'ready', machineId }]);
    expect(signIns).toEqual(['one-use-sign-in-1', 'one-use-sign-in-2']);
});
