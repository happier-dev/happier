import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { ServerFetchOptions } from '../../../../ui/sources/sync/http/client';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { BrokerJobV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySigningInputV1, createBrokerPressSigningInputV1,
    type BrokerEntryV1, type BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sealBrokerRentalOperandV1, type BrokerRentalStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { deriveManagedRestrictedMachineIdV1, ManagedBrokerRentalEnrollmentCredentialV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { sealMachineInstallationKeySelfBindingV1, signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { openManagedMachinePresetRecipientProjectionWithDataKeyV1, sealManagedMachinePresetContentV1, transitionManagedMachinePresetContentEncryptionModeV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { managedMachineActionEndpointPathV1, ManagedForegroundPairingV1Schema, type ManagedAcquireInputV1, type ManagedForegroundPairingV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, CLOUD_COMPUTER_OFFER_PATH_V1, CloudComputerOfferV1Schema, type CloudComputerOfferV1, type HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { hydrateManagedOpaquePresetMachineV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { createFileHomeConnectionDescriptorContinuityStore } from '@/app/features/homeConnectionDescriptorContinuity';
import { registerTerminalAuthRequestRoutes } from '@/app/api/routes/auth/registerTerminalAuthRequestRoutes';
import { resolveTerminalAuthRequestPolicyFromEnv, terminalAuthRequestExpiresAt } from '@/app/api/routes/auth/terminalAuthRequestPolicy';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { emitHostedPresetWake, subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { admitManagedAcquire } from '@/app/machines/managed/managedAcquire';
import { readHostedForegroundPairingBinding } from '@/app/machines/managed/hostedForegroundPairing';
import { readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { linkManagedEnrollmentInTx } from '@/app/machines/managed/managedMutations';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { routeHomeBrokerRentalHold } from '@/app/deployments/privateBroker/admitHomeBrokerRental';
import { recordHomeBrokerRentalLease } from '@/app/deployments/privateBroker/homeBrokerRentalLifecycle';
import { brokerFailure } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { getPlanQuotaSnapshot } from '@/app/plans/planQuotaSnapshot';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { enqueuePendingMessage } from '@/app/session/pending/pendingMessageService';
import { migrateAccountManagedMachinePresetsForModeInTx, readAccountManagedMachinePresetEncryptionMigrationInventoryInTx } from '@/app/machines/managed/machinePresetService';
import { readHomeProviderRefusalInTx } from './homeComputeProviders';
import { sealTeamComputeProviderKey } from './homeComputeProviderStorage';
import { extendHostedSandboxLeaseInTx, readHomeProviderUsageInTx, recordSandboxCreditEntryInTx, reserveHostedSandboxLease, settleHostedSandboxLeaseInTx } from './sandboxLedger';
import { db } from '@/storage/db';
import { expectHostedForegroundPairingRefusals } from './hostedForegroundPairing.testkit';
import { inTx } from '@/storage/inTx';
import { createConversionRecipientFixture, createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

// App approval reaches these native dependencies on import under Node.
vi.mock('expo-updates', async () => {
    const { createExpoUpdatesMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates');
    return createExpoUpdatesMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('../../../../ui/sources/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia');
    return createReactNativeSkiaMock();
});

// The installed provider package is an input to the Home. Give its real SSH adapter a
// sized offer so being unsized cannot accidentally make the transport test pass.
vi.mock('../../../../../packages/plugins/machine-digitalocean/package.json', async (importOriginal) => {
    const { default: metadata } = await importOriginal<{ default: typeof import('../../../../../packages/plugins/machine-digitalocean/package.json') }>();
    const provisioners = metadata.happier.hostedMachineProvisioners;
    return { default: { ...metadata, happier: { ...metadata.happier, hostedMachineProvisioners: {
        ...provisioners,
        digitalocean: { ...provisioners.digitalocean, sizes: {
            small: { regionSlug: 'nyc3', sizeSlug: 's-1vcpu-1gb', imageId: 1, publicNetworking: { ipv6: false } },
        } },
    } } } };
});

async function loadHostedPairingSigner() {
    const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
    installVitestRnShim();
    return import('../../../../ui/sources/auth/terminal/approveTerminalPairing');
}

const homeId = `srv_${'h'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;
let worker: ReturnType<typeof startHostedPresetWorker>;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'home-compute-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(async () => { try { await worker?.stop(); await harness?.close(); } finally { restoreEnv(initialEnv); } });

const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
const entry = (id: string, more: Partial<HomeComputeProviderV1> = {}): HomeComputeProviderV1 => ({ id, provider, state: 'active', ...more });

/** What the operator set, and a person with no provider account who presses for a computer. Only the provider's web address is a stand-in. */
async function openHome(entries: readonly HomeComputeProviderV1[], access?: object, content: object = {}, fundedBy?: { teamId: string },
    /** `null` when nobody chose one. */ retention: object | null = { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' }) {
    const configure = (next: readonly HomeComputeProviderV1[]) => { process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify(next); };
    configure(entries);
    process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify(Object.fromEntries(entries.map(({ id }) => [id, `key-of-${id}`])));
    if (access) process.env.HAPPIER_COMPUTE_ACCESS = JSON.stringify(access);
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const post = async (url: string, payload: object) => {
        let answer: { status: number; body: any } | undefined;
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'POST', url, payload,
                headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
            answer = { status: response.statusCode, body: response.json() };
        }, { authentication: 'real' });
        return answer!;
    };
    const presetId = randomUUID();
    const savedContent = { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small', ...fundedBy }, ...content } };
    const saved = await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
        contentEncryptionMode: 'plain', ...(retention ? { retention, wakeOnAcceptedMessage: true } : {}),
        content: savedContent, recipients: [] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const web = createE2bWeb(homeId);
    const onError = vi.fn();
    const errors = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
    const clock = { ahead: 0 };
    /** The way to the provider: `before` holds a request back, `answer` replaces what comes back. */
    const net: { before?: (path: string, init?: RequestInit) => Promise<void> | void; answer?: (path: string, init?: RequestInit) => Response | undefined } = {};
    const startWorker = () => {
        worker = startHostedPresetWorker({ redisEnabled: false, fetch: async (url, init) => {
            const path = new URL(String(url)).pathname;
            await net.before?.(path, init);
            const answer = await web.request(url, init);
            return net.answer?.(path, init) ?? answer;
        }, onError, now: () => new Date(Date.now() + clock.ahead) });
    };
    startWorker();
    const press = async (more: object = {}, requestId = randomUUID()) => {
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision }, ...more };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return await post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope });
    };
    const lease = (managedMachineId: string) => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId } });
    const row = (id: string) => db.managedMachine.findUniqueOrThrow({ where: { id } });
    const signedIn = async (id: string) => { await vi.waitFor(async () => {
        expect((await row(id)).enrolledMachineId, errors()).toBeTruthy();
        expect((await lease(id)).status).toBe('running');
    }, { timeout: 20_000 }); await worker.settled(); };
    const control = async (managedId: string, action: 'power.set' | 'delete', input: object) => await post('/v1/machines/managed/controller/admit-control',
        { action: `machines.managed.${action}`, requestId: randomUUID(), input: { homeId, managedId, when: 'now', expectedRevision: (await row(managedId)).intentRevision, ...input } });
    const power = async (managedId: string, intent: 'stop' | 'start') => await control(managedId, 'power.set', { intent });
    const look = async (managedId: string) => {
        emitHostedPresetWake({ kind: 'machine', machineId: (await row(managedId)).enrolledMachineId! });
        await worker.settled();
    };
    const offer = async (url = CLOUD_COMPUTER_OFFER_PATH_V1) => {
        let answer: unknown;
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            answer = (await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })).json();
        }, { authentication: 'real' });
        return answer;
    };
    return { presetId, revision, savedContent, offer, account, token, configure, web, net, clock, press, post, row, lease, signedIn, power, control, look, errors, startWorker };
}

it('makes a computer with the first provider in the operator\'s order for a person without a provider account', async () => {
    const { web, press, lease, signedIn, post } = await openHome([entry('first'), entry('second')]);
    const pressed = await press();
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    await signedIn(pressed.body.machine.id);
    expect((await lease(pressed.body.machine.id)).provider).toBe('first');
    expect(web.sandboxes.size).toBe(1);
    // The Home's key reaches neither the person nor the computer.
    const shown = await post(managedMachineActionEndpointPathV1('machines.managed.get'), { homeId, managedId: pressed.body.machine.id });
    expect(shown.status).toBe(200);
    // The App knows by the content who pays: `homeStop` is only for a computer paid through the Broker.
    expect(shown.body).toMatchObject({ machine: { homePower: true }, presetContent: { content: { v: { funding: { kind: 'home' } } } } });
    expect(shown.body.machine).not.toHaveProperty('homeStop');
    expect(JSON.stringify([pressed.body, shown.body])).not.toContain('key-of-');
    expect(JSON.stringify([...web.sandboxes.values()].map(({ guest }) => guest.commands))).not.toContain('key-of-');
}, 60_000);

it('refuses a rental signed by a key outside the present Account before any Home hold', async () => {
    const { account, press, web } = await openHome([entry('first')]);
    const operationId = randomUUID();
    const entryDigest = randomBytes(32).toString('base64url');
    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
    const signingSeed = deriveAccountSigningSeedV2(randomBytes(32));
    try {
        const sealedOperand = await sealBrokerRentalOperandV1({
            wrappingKey: { keyId: 'broker-test-key', publicKey: Buffer.from(wrapping.publicKey).toString('base64url') },
            operandId: operationId, value: { answerKey: randomBytes(32).toString('base64url') }, randomBytes,
        });
        if (!sealedOperand) throw new Error('Expected the App to seal the rental operand');
        const issuedAt = Date.now();
        const input = {
            kind: 'rental-start',
            entries: [{ entryDigest, providerId: 'first' }],
            renterSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(signingSeed)).toString('base64url'),
            renterEncryptionPublicKey: Buffer.from(wrapping.publicKey).toString('base64url'),
            funding: { kind: 'home', size: 'small' },
            retention: { kind: 'run', endsAt: issuedAt + 60_000 },
            home: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
            sealedOperand,
        } satisfies BrokerRentalStartV1;
        const request = {
            v: 1, brokerId: 'broker-test', homeId, operationId, issuedAt, expiresAt: issuedAt + 30_000,
            actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requester: { accountId: account.id, sessionId: null }, entries: [{ entryDigest }],
            inputDigest: computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, input),
        } satisfies BrokerPressV1;
        const signature = Buffer.from(await signAccountMlDsa65(createBrokerPressSigningInputV1(request), signingSeed, randomBytes)).toString('base64url');
        const started = await press({ homeFunding: input.funding, brokerRental: { input, press: { request, signature } } }, operationId);
        expect(started.status).toBe(403);
        expect(started.body).toMatchObject({ code: 'permission_denied' });
        await worker.settled();
        expect(await db.managedMachine.count({ where: { homeId, admittedActionRequestId: operationId } })).toBe(0);
        expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
        expect(web.calls).toEqual([]);
    } finally {
        wrapping.secretKey.fill(0);
        signingSeed.fill(0);
    }
}, 60_000);

it.each(['e2ee', 'plain'] as const)('reissues one restricted sign-in for the same %s rental and retires the prior enrollment credential', async mode => {
    const seed = 49;
    const encryptedAccount = mode === 'e2ee' ? await createRotatedE2eeAccount({ seed }) : null;
    const accountId = encryptedAccount?.accountId ?? (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    const current = await inTx(tx => readCurrentAccountPqBindingInTx(tx, accountId));
    if (encryptedAccount && !current) throw new Error('Expected the Account binding');
    const presetId = randomUUID();
    const managedId = randomUUID();
    const operationId = randomUUID();
    const endsAt = Date.now() + 120_000;
    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
    const guest = await createXWingDraft11Recipient(randomBytes(32));
    const ownerSecret = new Uint8Array(32).fill(seed + 12);
    const ownerSeed = deriveAccountSigningSeedV2(ownerSecret);
    try {
        const sealedOperand = await sealBrokerRentalOperandV1({ wrappingKey: { keyId: 'broker-test-key',
            publicKey: Buffer.from(wrapping.publicKey).toString('base64url') }, operandId: operationId,
            value: { answerKey: randomBytes(32).toString('base64url') }, randomBytes });
        if (!sealedOperand) throw new Error('Expected an opaque rental operand');
        const entryDigest = randomBytes(32).toString('base64url');
        const input = {
            kind: 'rental-start', entries: [{ entryDigest, providerId: 'first' }],
            renterSigningPublicKey: current?.binding.mlDsa65Pk ?? Buffer.from(await deriveAccountMlDsa65PublicKey(ownerSeed)).toString('base64url'),
            ...(current ? { renterEncryptionPublicKey: current.binding.xWingDraft11Pk } : {}), funding: { kind: 'home', size: 'small' },
            retention: { kind: 'run', endsAt }, sealedOperand,
            home: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
        } satisfies BrokerRentalStartV1;
        const issuedAt = Date.now();
        const request = {
            v: 1, brokerId: 'broker-test', homeId, operationId, issuedAt, expiresAt: issuedAt + 30_000,
            actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requester: { accountId, sessionId: null }, entries: [{ entryDigest }],
            inputDigest: computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, input),
        } satisfies BrokerPressV1;
        const signature = Buffer.from(await signAccountMlDsa65(createBrokerPressSigningInputV1(request), ownerSeed, randomBytes)).toString('base64url');
        const content = { v: 1 as const, name: 'Funded sandbox', funding: input.funding };
        const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
            ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
        }));
        const launch = encryptedAccount
            ? await (async () => {
                const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId, mode: 'e2ee', content,
                    recipientCensus: census.recipients, randomBytes, actor: { accountId, readXWingPublicKey: async () => encryptedAccount.currentRecipient.publicKey } });
                return storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] });
            })()
            : storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: { t: 'plain', v: content }, recipients: [] });
        // Pre-existing Home admission and receipt are the input to this enrollment-owner contract.
        await db.managedMachine.create({ data: {
            id: managedId, homeId, custodianAccountId: accountId, presetId, presetRevision: 1, admittedActionRequestId: operationId,
            allocation: 'bound', wakeOnAcceptedMessage: false, retention: { kind: 'deadline', at: endsAt, effect: 'stop' }, launch,
            admittedInput: { enrollmentAccountId: accountId,
                computeInput: { selection: { kind: 'preset', homeId, id: presetId, revision: 1 },
                    homeFunding: input.funding, brokerRental: { press: { request, signature }, input } },
                brokerRentalAnswer: { managedId, endsAt, sealedAnswer: 'opaque-receipt' },
            },
        } });
        const installationId = randomUUID();
        const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId });
        const installationMlDsa65PublicKey = installationKeyPairFixture().publicKey;
        const scope = { homeId, accountId, machineId, installationId };
        const installation = { installationId, installationMlDsa65Pk: Buffer.from(installationMlDsa65PublicKey).toString('base64url'),
            installationXWingPk: Buffer.from(guest.publicKey).toString('base64url') };
        const installationBinding = current ? await signMachineInstallationBindingV1({
            payload: { v: 1, ...scope, ...installation },
            recoverySecret: ownerSecret, accountMlDsa65Pk: current.binding.mlDsa65Pk, randomBytes,
        }) : null;
        const issuePlain = { kind: 'issue-machine-plain', installation };
        const issuance = encryptedAccount ? {
            kind: 'issue', installationBinding,
            installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
                target: { ...scope, installationMlDsa65PublicKey, installationXWingPublicKey: guest.publicKey },
                contentRoot: encryptedAccount.rotatedRoot, restricted: true, randomBytes,
            }),
        } : issuePlain;
        const correlation = { homeId, managedId, requestId: operationId, expectedIntentRevision: 0 };
        const issue = async (brokerRentalEnrollment = issuance) => {
            const token = await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            try {
                machinesRoutes(app);
                await app.ready();
                const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/enrollment-context',
                    headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' },
                    payload: { ...correlation, brokerRentalEnrollment } });
                return { status: response.statusCode, body: response.json() };
            } finally {
                await app.close();
            }
        };
        if (mode === 'e2ee') {
            const mismatched = await issue(issuePlain);
            expect(mismatched.status).toBe(403);
            expect(mismatched.body.code).toBe('permission_denied');
        }
        const issueCredential = async () => {
            const response = await issue();
            expect(response.status, response.status === 200 ? undefined : response.body.code).toBe(200);
            return ManagedBrokerRentalEnrollmentCredentialV1Schema.parse(response.body);
        };
        const verify = (token: string) => auth.verifyTokenDisposition(token, { allowLegacyHome: false });
        const first = await issueCredential();
        const firstAuth = await verify(first.token);
        if (firstAuth.status !== 'verified' || !firstAuth.credential.signIn) throw new Error('Expected verified initial enrollment sign-in');
        const second = await issueCredential();
        const secondAuth = await verify(second.token);
        if (secondAuth.status !== 'verified' || !secondAuth.credential.signIn) throw new Error('Expected verified replacement sign-in');
        await expect(verify(first.token)).resolves.toEqual({ status: 'invalid' });
        expect(secondAuth.credential.signIn.id).not.toBe(firstAuth.credential.signIn.id);
        expect(secondAuth.credential).toMatchObject({ userId: accountId, restrictedMachine: {
            homeId, machineId, installationId, managedEnrollment: { managedId, requestId: operationId },
        } });
        await db.machine.create({ data: { id: machineId, accountId, installationId, installationMlDsa65PublicKey: Buffer.from(installationMlDsa65PublicKey),
            ...(installationBinding ? { installationBinding } : {}),
            installationXWingPublicKey: Buffer.from(guest.publicKey), accessClass: 'restricted', metadata: '', metadataVersion: 1 } });
        const link = (signInId: string) => inTx(tx => linkManagedEnrollmentInTx(tx, correlation, accountId, machineId, undefined, signInId));
        await expect(link(firstAuth.credential.signIn.id)).rejects.toMatchObject({ code: 'enrollment_retired' });
        if (mode === 'plain') {
            await db.machine.update({ where: { id: machineId }, data: { accessClass: 'full' } });
            await expect(link(secondAuth.credential.signIn.id)).rejects.toMatchObject({ code: 'enrollment_retired' });
            await db.machine.update({ where: { id: machineId }, data: { accessClass: 'restricted', installationXWingPublicKey: null } });
            await expect(link(secondAuth.credential.signIn.id)).rejects.toMatchObject({ code: 'enrollment_retired' });
            await db.machine.update({ where: { id: machineId }, data: { installationXWingPublicKey: Buffer.from(guest.publicKey) } });
        }
        await expect(link(secondAuth.credential.signIn.id)).resolves.toBeUndefined();
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId }, select: { enrolledMachineId: true } }))
            .toEqual({ enrolledMachineId: machineId });
    } finally {
        wrapping.secretKey.fill(0);
        guest.secretKey.fill(0);
        ownerSecret.fill(0);
        ownerSeed.fill(0);
        encryptedAccount?.rotatedRoot.fill(0);
    }
}, 60_000);

it('starts when the App sends the saved content along', async () => {
    const { savedContent, web, press, signedIn } = await openHome([entry('first')]);
    const pressed = await press({ presetContentOverride: { content: savedContent } });
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    await signedIn(pressed.body.machine.id);
    expect(web.sandboxes.size).toBe(1);
}, 60_000);

it('moves on to the next provider only when the first certainly made nothing', async () => {
    const { web, net, press, lease, signedIn } = await openHome([
        entry('first'), entry('excluded', { allowedSizes: ['standard'] }),
        entry('second', { allowedSizes: ['small'] }),
    ]);
    web.state.acceptedKey = 'key-of-second';
    const attemptedKeys = new Set<string>();
    net.before = (_path, init) => {
        const key = new Headers(init?.headers).get('x-api-key');
        if (key) attemptedKeys.add(key);
    };
    const { status, body } = await press();
    expect(status, JSON.stringify(body)).toBe(200);
    await signedIn(body.machine.id);
    expect((await lease(body.machine.id)).provider).toBe('second');
    expect([...attemptedKeys]).toEqual(['key-of-first', 'key-of-second']);
    expect(web.sandboxes.size).toBe(1);
}, 60_000);

const oneComputer = { who: 'everyone', standardHoursPerPersonPerMonth: 5, machinesAtOncePerPerson: 1 };
it.each(['paused', 'key removed', 'removed'] as const)('does not retry earlier providers when the refusing provider is %s', async change => {
    const first = entry('first', { state: 'paused' });
    const second = entry('second');
    const third = entry('third');
    const { configure, web, net, press, lease, signedIn, row, errors } = await openHome([first, second, third], oneComputer);
    net.before = (_path, init) => {
        const key = new Headers(init?.headers).get('x-api-key');
        if (key !== 'key-of-second') {
            delete web.state.acceptedKey;
            return;
        }
        web.state.acceptedKey = 'key-of-nobody';
        const activeFirst = { ...first, state: 'active' as const };
        if (change === 'removed') configure([activeFirst, third]);
        else if (change === 'paused') configure([activeFirst, { ...second, state: 'paused' }, third]);
        else {
            configure([activeFirst, second, third]);
            process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify({ first: 'key-of-first', third: 'key-of-third' });
        }
    };
    const { body: { machine: { id } } } = await press();
    if (change === 'removed') {
        await vi.waitFor(async () => {
            expect(readManagedAdmissionState((await row(id)).admittedInput).homeCreation, errors()).toEqual({ errorCode: 'provider_unavailable' });
        }, { timeout: 5000 });
        expect(await lease(id)).toMatchObject({ status: 'failed', settledCredits: 0 });
        expect(web.sandboxes.size).toBe(0);
    } else {
        await signedIn(id);
        expect((await lease(id)).provider).toBe('third');
        expect(web.sandboxes.size).toBe(1);
    }
}, 60_000);

const countOn = async (provider: string) => (await inTx(tx => readHomeProviderUsageInTx(tx, [provider], new Date()))).get(provider)!.on;

it('gives the hours back when no provider makes the computer, and lets the person try again', async () => {
    const { web, press, row, lease, signedIn, offer, errors } = await openHome([entry('first'), entry('second')], oneComputer);
    const whole = await offer();
    web.state.acceptedKey = 'key-of-nobody';
    const { body: { machine: { id } } } = await press();
    await vi.waitFor(async () => { expect(readManagedAdmissionState((await row(id)).admittedInput).homeCreation, errors()).toEqual({ errorCode: 'provider_unavailable' }); }, { timeout: 20_000 });
    await worker.settled();
    expect(await row(id)).toMatchObject({ allocation: 'confirmed-absent' });
    expect(await offer()).toEqual(whole);
    expect([await countOn('first'), await countOn('second')]).toEqual([0, 0]);

    // One that an older Home left like that ends with the next look, however old it is.
    await db.hostedSandboxLease.update({ where: { managedMachineId: id }, data: { status: 'reserved', endedAt: null, expiresAt: new Date(0) } });
    expect(await offer()).not.toEqual(whole);
    emitHostedPresetWake({ kind: 'lifecycle' });
    await worker.settled();
    expect(await offer()).toEqual(whole);
    expect((await lease(id)).settledCredits).toBe(0);

    delete web.state.acceptedKey;
    const again = await press();
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    await signedIn(again.body.machine.id);
}, 60_000);

it('gives the hours back when the person cancels a computer before any provider was asked', async () => {
    const { web, press, post, row, offer } = await openHome([entry('first')], oneComputer);
    const whole = await offer();
    // The Home does nothing until the cancel itself calls it.
    await worker.stop();
    const { body: { machine: { id } } } = await press();
    expect(await row(id)).toMatchObject({ allocation: 'unsubmitted' });
    expect(await offer()).not.toEqual(whole);
    const called = vi.fn();
    const unsubscribe = subscribeHostedPresetWake(called);
    const canceled = await post(managedMachineActionEndpointPathV1('machines.managed.cancel'),
        { homeId, managedId: id, expectedIntentRevision: (await row(id)).intentRevision });
    unsubscribe();
    expect(canceled.status, JSON.stringify(canceled.body)).toBe(200);
    expect(called).toHaveBeenCalledWith({ kind: 'lifecycle' });
    worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError: vi.fn() });
    await worker.settled();
    expect(await offer()).toEqual(whole);
    expect(await countOn('first')).toBe(0);
    // No provider refused it, so it is no failed start for the operator.
    expect(await db.hostedSandboxLease.count({ where: { status: 'failed' } })).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);

it('stays with a provider whose answer got lost and finds the computer it made', async () => {
    const { web, press, lease, signedIn } = await openHome([entry('first'), entry('second')]);
    web.state.losesCreate = true;
    const { body } = await press();
    await signedIn(body.machine.id);
    expect((await lease(body.machine.id)).provider).toBe('first');
    expect(web.state.created).toBe(1);
}, 60_000);

it.each([
    { why: 'paused or draining', entries: [entry('first', { state: 'paused' }), entry('second', { state: 'draining' })], code: 'acquisition_disabled' },
    { why: 'at its monthly limit', entries: [entry('first', { standardHourUsd: 1, monthlySpendUsd: 0 })], code: 'spend_limit_reached' },
    { why: 'closed to everyone', entries: [entry('first')], access: { who: 'nobody' }, code: 'acquisition_disabled' },
])('makes nothing when every provider is $why', async ({ entries, access, code }) => {
    const { web, press } = await openHome(entries, access);
    expect(await press()).toMatchObject({ status: 409, body: { code } });
    expect(await db.managedMachine.count()).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);

it('makes no Home computer when a deployment daily limit cannot be read', async () => {
    const { web, press } = await openHome([entry('first', { standardHourUsd: 1 })]);
    vi.stubEnv('HAPPIER_COMPUTE_DAILY_SPEND_USD', '$10');
    expect(await press()).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
    expect(await db.managedMachine.count()).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);

it('makes no Home computer when the deployment setting for who may start one cannot be read', async () => {
    const { web, press } = await openHome([entry('first')]);
    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', "{who: 'nobody'}");
    expect(await press()).toMatchObject({ status: 409, body: { code: 'acquisition_disabled' } });
    expect(await db.managedMachine.count()).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);

it('uses the next provider for the second computer when the first may only have one on', async () => {
    const { press, lease, signedIn } = await openHome([entry('first', { machinesAtOnce: 1 }), entry('second')]);
    for (const expected of ['first', 'second']) {
        const { body } = await press();
        await signedIn(body.machine.id);
        expect((await lease(body.machine.id)).provider).toBe(expected);
    }
}, 60_000);

it.each([
    { action: 'start', scenario: 'at the daily limit', daily: '2', month: 10, refuse: true },
    { action: 'start', scenario: 'just below the daily limit', daily: '2.001', month: 10, refuse: false },
    { action: 'start', scenario: 'on the next UTC day', daily: '2', month: 10, rollover: true, refuse: false },
    { action: 'start', scenario: 'with a blank daily limit', daily: undefined, month: 10, refuse: false },
    { action: 'start', scenario: 'at a monthly limit alone', daily: undefined, month: 1, refuse: true },
    { action: 'start', scenario: 'exactly at a fractional monthly limit', month: 0.07, rate: 0.10, credits: 700, refuse: true },
    { action: 'start', scenario: 'one millicredit below a fractional monthly limit', month: 0.07, rate: 0.10, credits: 699, refuse: false },
    { action: 'wake', scenario: 'at the daily limit', daily: '2', month: 10, refuse: true },
    { action: 'wake', scenario: 'just below the daily limit', daily: '2.001', month: 10, refuse: false },
    { action: 'wake', scenario: 'on the next UTC day', daily: '2', month: 10, rollover: true, refuse: false },
    { action: 'wake', scenario: 'with a blank daily limit', daily: undefined, month: 10, refuse: false },
    { action: 'wake', scenario: 'at a monthly limit alone', daily: undefined, month: 1, refuse: true },
])('admits a $action only within the configured thresholds $scenario', async ({ action, daily, month, rate = 1, credits = 1000, rollover, refuse }) => {
    const first = entry('first', { standardHourUsd: rate, monthlySpendUsd: month });
    const second = entry('second', { standardHourUsd: 2, monthlySpendUsd: 10, state: 'draining' });
    const home = await openHome([first, second]);
    let sleeping: string | undefined;
    if (action === 'wake') {
        const created = await home.press();
        expect(created.status).toBe(200);
        sleeping = created.body.machine.id as string;
        await home.signedIn(sleeping);
        expect((await home.power(sleeping, 'stop')).status).toBe(200);
        await vi.waitFor(async () => { expect(await home.lease(sleeping!)).toMatchObject({ status: 'hibernated' }); });
        home.clock.ahead = 86_400_000;
    }

    // Measured spend at the first provider and $1 of unused time held at the second.
    const now = new Date(Date.now() + home.clock.ahead);
    const day = new Date(now.toISOString().slice(0, 10));
    if (rollover) day.setUTCDate(day.getUTCDate() - 1);
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: home.account.id,
        kind: 'provider_spend', bucket: first.id, credits, createdAt: day } });
    await reserveHostedSandboxLease({ accountId: home.account.id, managedMachineId: randomUUID(), provider: second.id,
        resourceTier: 'standard_2vcpu_4gb', now });
    if (daily === undefined) delete process.env.HAPPIER_COMPUTE_DAILY_SPEND_USD;
    else process.env.HAPPIER_COMPUTE_DAILY_SPEND_USD = daily;

    if (!sleeping) {
        const started = await home.press();
        if (refuse) expect(started).toMatchObject({ status: 409, body: { code: 'spend_limit_reached' } });
        else expect(started.status).toBe(200);
    } else {
        expect((await home.power(sleeping, 'start')).status).toBe(200);
        if (refuse) {
            await vi.waitFor(async () => { expect((await home.row(sleeping!)).admittedInput)
                .toMatchObject({ refusedStart: { errorCode: 'spend_limit_reached' } }); });
            expect(await home.lease(sleeping)).toMatchObject({ status: 'hibernated' });
        } else {
            await home.signedIn(sleeping);
        }
    }
}, 60_000);

it('keeps a computer on past its first hour, stops it, and starts it again at the same provider while that drains but not while it is paused', async () => {
    const { web, press, lease, signedIn, clock, look, power, control, row, configure, errors } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    await db.machine.update({ where: { id: (await row(id)).enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy' } });
    const { expiresAt } = await lease(id);
    clock.ahead = 65 * 60_000;
    await look(id);
    expect(await lease(id)).toMatchObject({ status: 'running' });
    expect((await lease(id)).expiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());

    const saved = (await row(id)).launch as {
        content: { t: 'plain'; v: { nativeResult: { resource: { value: { sandboxId: string } } } } };
    };
    saved.content.v.nativeResult.resource.value.sandboxId = 'conflicting-snapshot-target';
    await db.managedMachine.update({ where: { id }, data: { launch: saved } });

    const stopped = await power(id, 'stop');
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);

    configure([entry('first', { state: 'paused' })]);
    await power(id, 'start');
    await look(id);
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);

    configure([entry('first', { state: 'draining', allowedSizes: ['standard'] })]);
    expect((await power(id, 'start')).status).toBe(200);
    await vi.waitFor(async () => { expect(await lease(id), JSON.stringify([errors(), web.calls.slice(-6), (await row(id)).desired, (await row(id)).observation, (await row(id)).admittedInput]))
        .toMatchObject({ status: 'running', provider: 'first' }); }, { timeout: 20_000 });
    expect(web.state.created).toBe(1);

    expect((await control(id, 'delete', { intent: 'delete', reviewedDependencies: true })).status).toBe(200);
    await vi.waitFor(() => { expect(web.sandboxes.size).toBe(0); }, { timeout: 20_000 });
    expect(web.calls.filter(call => call.includes('conflicting-snapshot-target'))).toEqual([]);
}, 90_000);

it('goes on with the setup when a person starts a computer they stopped before it was ready', async () => {
    const { web, net, press, lease, power, row, errors } = await openHome([entry('first')]);
    const bootstrapRead = Promise.withResolvers<void>();
    const finishRead = Promise.withResolvers<void>();
    net.before = async (path, init) => {
        if (path !== '/sandboxes/sandbox-1' || init?.method !== 'GET'
            || !await db.managedMachine.findFirst({ where: { enrolledMachineId: { not: null } } })) return;
        // Hold the first setup's guest lookup while both power requests are committed.
        delete net.before;
        bootstrapRead.resolve();
        await finishRead.promise;
    };
    const { body: { machine: { id } } } = await press();
    try {
        await bootstrapRead.promise;
        expect((await power(id, 'stop')).status).toBe(200);
        await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
        expect((await power(id, 'start')).status).toBe(200);
    } finally {
        finishRead.resolve();
    }
    await vi.waitFor(async () => {
        expect(await lease(id), errors()).toMatchObject({ status: 'running' });
        const machine = await db.machine.findUniqueOrThrow({ where: { id: (await row(id)).enrolledMachineId! } });
        expect(machine.active, errors()).toBe(true);
    }, { timeout: 20_000 });
    expect(web.state.created).toBe(1);
}, 90_000);

it('makes a new computer by the operator\'s choices whatever else a preset names', async () => {
    const native = { contributionRef: provider, schemaVersion: 1 };
    const { web, press, signedIn } = await openHome([entry('first')], undefined, {
        launch: { provider, schemaVersion: 1, name: 'Cloud computer', choices: {} },
        nativeResult: { kind: 'bound', resource: { ...native, value: { sandboxId: 'sandbox-of-somebody-else', managedId: 'their-computer' } } },
    });
    const pressed = await press();
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    await signedIn(pressed.body.machine.id);
    expect(web.state.created).toBe(1);
    expect(web.calls.filter(call => call.includes('somebody-else'))).toEqual([]);
}, 60_000);

it('takes nobody\'s word but its own for which computer it provides', async () => {
    const { press, post, signedIn, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const before = await row(id);
    const stored = before.launch as { presetContent: unknown };
    const correlation = { homeId, managedId: id, expectedIntentRevision: before.intentRevision, requestId: before.admittedActionRequestId };
    const presetContent = { t: 'plain', v: { v: 1, name: 'Mine now' } };
    const observation = { observedAt: Date.now(), availability: 'present', power: 'running' };
    for (const [path, body] of [
        ['submit', { ...correlation, presetContent }],
        ['report', { ...correlation, result: { kind: 'bound' }, presetContent, observation }],
        ['report-intent', { ...correlation, result: { kind: 'accepted' }, presetContent, observation }],
    ] as const) {
        expect(await post(`/v1/machines/managed/controller/${path}`, body), path).toMatchObject({ status: 403, body: { code: 'permission_denied' } });
    }
    expect((await row(id)).launch).toEqual(stored);
}, 60_000);

it('leaves nobody a control that takes the computer out of its care', async () => {
    const { press, post, signedIn, row } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const { intentRevision } = await row(id);
    const target = { homeId, managedId: id };
    for (const [action, input] of [
        ['power.set', { ...target, intent: 'stop', when: 'after-idle', afterMs: 60 * 60_000 }],
        ['delete', { ...target, intent: 'delete', when: 'after-idle', afterMs: 60 * 60_000, reviewedDependencies: true }],
        ['controller.update', { ...target, expectedIntentRevision: intentRevision, controller: null, reviewedPendingEffects: true }],
        ['retire', { ...target, expectedIntentRevision: intentRevision, manualResponsibility: true }],
    ] as const) {
        const answer = await post('/v1/machines/managed/controller/admit-control', { action: `machines.managed.${action}`, requestId: randomUUID(), input });
        expect(answer, action + JSON.stringify(answer.body)).toMatchObject({ status: 403, body: { code: 'permission_denied' } });
    }
    expect(await row(id)).toMatchObject({ desired: 'start', archivedAt: null });
}, 60_000);

it('turns a computer off again when what paid for its start ran out meanwhile', async () => {
    const { web, press, signedIn, power, lease, row, clock, errors } = await openHome([entry('first')]);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    await power(id, 'stop');
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    web.state.connected = () => { clock.ahead += 3 * 60 * 60_000; };
    await power(id, 'start');
    await vi.waitFor(async () => { expect((await row(id)).desired, errors()).toBe('stop'); }, { timeout: 20_000 });
    await worker.settled();
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
    expect(['reserved', 'running']).not.toContain((await lease(id)).status);
    expect(web.calls.filter(call => call.endsWith('/connect') && call.startsWith('POST')).length).toBeLessThan(5);
}, 90_000);

it.each([
    { hoursUsedUp: false, code: 'concurrent_computer_limit_reached' },
    { hoursUsedUp: true, code: 'insufficient_credits' },
])('uses $code when a new start and a wake reach the person’s limits', async ({ hoursUsedUp, code }) => {
    const { account, web, press, signedIn, power, lease, row } = await openHome([entry('first')], oneComputer);
    const { body: { machine: first } } = await press();
    await signedIn(first.id);
    await power(first.id, 'stop');
    await vi.waitFor(async () => { expect(await lease(first.id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    const { body: { machine: second } } = await press();
    await signedIn(second.id);
    if (hoursUsedUp) {
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: randomUUID(), accountId: account.id, kind: 'adjustment', bucket: 'included', credits: -5000,
        }));
    }
    expect(await press()).toMatchObject({ status: 409, body: { code } });
    await power(first.id, 'start');
    await worker.settled();
    expect((await lease(first.id)).status).toBe('hibernated');
    expect((await row(first.id)).admittedInput).toMatchObject({ refusedStart: { errorCode: code } });
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused', 'running']);
}, 90_000);

it.each(['creating', 'restarting'] as const)('uses plan hours instead of the saved at-once limit when %s', async operation => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const { account, press, signedIn, power, lease } = await openHome([entry('first')], { who: 'everyone', machinesAtOncePerPerson: 1 });
    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin' } });
    const first = await press();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const firstId = first.body.machine.id;
    await signedIn(firstId);
    if (operation === 'restarting') {
        expect((await power(firstId, 'stop')).status).toBe(200);
        await vi.waitFor(async () => { expect(await lease(firstId)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    }
    const second = await press();
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    await signedIn(second.body.machine.id);
    if (operation === 'restarting') {
        expect((await power(firstId, 'start')).status).toBe(200);
        await signedIn(firstId);
    }
    expect(await lease(firstId)).toMatchObject({ status: 'running' });
}, 90_000);

it.each(['Home native fallback', 'Team native', 'Team native fallback'] as const)(
    'reserves an encrypted foreground computer using %s and skips sized SSH', async (placement) => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const team = await db.team.create({ data: { name: 'Paying', paidSeats: 2 } });
    const ssh = { pluginId: 'happier.machine.digitalocean', localId: 'digitalocean' };
    const teamNative = placement !== 'Home native fallback';
    const teamOnly = placement === 'Team native';
    const { account, presetId, revision, savedContent, lease, row, web, net, press: pressAtHome, errors, offer } = await openHome([
        entry('ssh-before', { provider: ssh }),
        ...teamOnly ? [] : [entry('first'), entry('ssh-after', { provider: ssh }), entry('fallback')],
    ], undefined, { name: 'Private computer name' }, { teamId: team.id });
    if (teamNative) {
        const entries = [entry('team-ssh-before', { provider: ssh }), entry('team-native'), entry('team-ssh-after', { provider: ssh })];
        for (const [position, providerEntry] of entries.entries()) {
            const { id } = providerEntry;
            await db.teamComputeProvider.create({ data: { id, teamId: team.id, position, revision: 1, entry: providerEntry,
                encryptedSecrets: sealTeamComputeProviderKey(team.id, id, `key-of-${id}`) } });
        }
    }
    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
    const recoverySecret = tweetnacl.randomBytes(32);
    const { publicKey } = tweetnacl.box.keyPair();
    const { recipient } = await createConversionRecipientFixture(account.id, recoverySecret);
    const sealed = (await transitionManagedMachinePresetContentEncryptionModeV1({
        presetId, fromMode: 'plain', toMode: 'e2ee', source: { content: savedContent, recipientEnvelope: null },
        accountId: account.id, targetContentPublicKey: publicKey, targetAccountRecipient: recipient, randomBytes: tweetnacl.randomBytes,
    }))!;
    const migrated = await inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, {
        accountId: account.id, fromMode: 'plain', toMode: 'e2ee', ownerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
        targetRecipient: recipient, directive: { presets: [{ presetId, expectedRevision: revision, replacement: sealed }], snapshots: [] },
    }));
    expect(migrated).toEqual({ status: 'applied' });
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    const preset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const press = async (teamId: string, policy?: Pick<Extract<ManagedAcquireInputV1, { selection: { kind: 'preset' } }>,
        'retention' | 'wakeOnAcceptedMessage' | 'creationScopeRetention'>) => {
        const input = {
            selection: { kind: 'preset' as const, homeId, id: presetId, revision: preset.revision },
            homeFunding: { kind: 'home' as const, size: 'small' as const, teamId },
            ...policy,
        };
        const requestId = randomUUID();
        return admitManagedAcquire({ requesterAccountId: account.id, custodianAccountId: account.id,
            homeCreation: {}, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, input }),
            input: { requestId, input, continuationPresent: false },
        });
    };
    expect(await db.hostedSandboxLease.count()).toBe(0);
    await expect(press(randomUUID())).rejects.toMatchObject({ code: 'insufficient_credits' });
    for (const policy of [{ retention: { kind: 'until-delete' } }, { wakeOnAcceptedMessage: false },
        { creationScopeRetention: { effect: 'stop' } }] as const) {
        await expect.soft(press(team.id, policy)).rejects.toMatchObject({ code: 'acquisition_disabled' });
    }

    const inputs = { selection: { kind: 'preset' as const, homeId, id: presetId, revision: preset.revision },
        homeFunding: { kind: 'home' as const, size: 'small' as const, teamId: team.id } };
    const offerPath = CLOUD_COMPUTER_OFFER_PATH_V1 + '?funding=direct';
    expect(await offer(offerPath)).not.toHaveProperty('encryptedStartReady');
    expect(await offer(offerPath + '&encryptedStartReadiness=1')).toMatchObject({
        sizes: teamOnly ? [] : expect.arrayContaining(['small']),
        encryptedStartReady: true,
        ...(teamNative ? { sources: expect.arrayContaining([expect.objectContaining({
            team: { id: team.id, name: team.name }, directTeamProviderSizes: expect.arrayContaining(['small']),
        })]) } : {}),
    });
    const expectedProvider = {
        'Home native fallback': 'fallback',
        'Team native': 'team-native',
        'Team native fallback': 'first',
    }[placement];
    web.state.acceptedKey = `key-of-${expectedProvider}`;
    const creates = vi.fn();
    let guestPreparation = false;
    const releaseGuestPreparation = Promise.withResolvers<void>();
    net.before = async (path, init) => {
        if (path === '/v2/sandboxes' && init?.method === 'POST') {
            creates(JSON.parse(new TextDecoder().decode(init.body as Uint8Array)));
        }
        if (path === '/process.Process/Start') {
            guestPreparation = true;
            await releaseGuestPreparation.promise;
            init?.signal?.throwIfAborted();
        }
    };
    const pressed = await pressAtHome(inputs);
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    const { machine } = pressed.body;
    try {
        await vi.waitFor(() => expect(guestPreparation, errors()).toBe(true), { timeout: 20_000 });
        expect(await row(machine.id), errors()).toMatchObject({ allocation: 'bound', enrolledMachineId: null, launch: { content: sealed.content } });
        expect(JSON.stringify(await row(machine.id))).not.toContain('Private computer name');
        expect(await db.hostedSandboxLease.count()).toBe(1);
        const funded = await lease(machine.id);
        expect(funded).toMatchObject({ provider: expectedProvider, teamId: team.id, providerResourceId: 'sandbox-1' });
        if (teamOnly) {
            expect(funded.reservedCredits).toBe(0);
            expect(await offer(offerPath + `&encryptedStartReadiness=1&existingManagedId=${machine.id}`))
                .toMatchObject({ encryptedStartReady: true, existingTeamFunding: 'provider' });
        } else {
            expect(funded.reservedCredits).toBeGreaterThan(0);
        }
        const ids = ['ssh-before', 'first', 'ssh-after', 'team-ssh-before', 'team-native', 'team-ssh-after'];
        const refusals = await inTx(tx => Promise.all(ids.map(id => readHomeProviderRefusalInTx(tx, id))));
        const refused = expect.objectContaining({ code: expect.any(String) });
        expect(refusals).toEqual([null, teamNative ? null : refused, null, null, placement === 'Team native fallback' ? refused : null, null]);
        expect(web.calls.every(call => !call.includes('/v2/droplets'))).toBe(true);
        expect(creates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            metadata: {
                'happier-home-id': homeId,
                'happier-compute-connection-id': expectedProvider,
                'happier-managed-id': machine.id,
            },
            templateID: expect.stringMatching(/^happier-base-/),
        }));
        expect(JSON.stringify(creates.mock.calls)).not.toMatch(/Private computer name|paying|agentStart|recipient/i);
        expect(web.calls.every(call => !call.includes('/process.Process/') && !call.includes('/files'))).toBe(true);
    } finally {
        const stopped = worker.stop();
        releaseGuestPreparation.resolve();
        await stopped;
    }
}, 60_000);

type HomeFixture = Awaited<ReturnType<typeof openHome>>;
type EncryptedNativeGuestFixture = HomeFixture & Readonly<{
    managedId: string;
    authClock: { earliestMs: number };
    read: (includeForegroundPairing?: boolean) => ReturnType<HomeFixture['post']>;
    pairing: (previousTerminalAuthRequestId?: string) => Promise<ManagedForegroundPairingV1>;
    expiresAt: (pairing: ManagedForegroundPairingV1) => Promise<number>;
    approve: (pairing: ManagedForegroundPairingV1, verifyRefusals?: boolean) => Promise<{ status: string; machineId?: string }>;
    /** What the person's App makes of the Home's answer with the key of their Account. */
    open: () => Promise<ManagedMachineFullV1 | null>;
}>;

async function withEncryptedNativeGuest(run: (fixture: EncryptedNativeGuestFixture) => Promise<void>): Promise<void> {
    const home = await openHome([entry('first')]);
    const { account, token, presetId, savedContent, revision, post, row, web, errors } = home;
    const recoverySecret = tweetnacl.randomBytes(32);
    const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
    const { publicKey } = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret));
    const { recipient, openDataKey } = await createConversionRecipientFixture(account.id, recoverySecret);
    const sealed = await transitionManagedMachinePresetContentEncryptionModeV1({
        presetId, fromMode: 'plain', toMode: 'e2ee', source: { content: savedContent, recipientEnvelope: null },
        accountId: account.id, targetContentPublicKey: publicKey, targetAccountRecipient: recipient, randomBytes: tweetnacl.randomBytes,
    });
    if (!sealed) throw new Error('Expected the App to seal the preset');
    expect(await inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, {
        accountId: account.id, fromMode: 'plain', toMode: 'e2ee', ownerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
        targetRecipient: recipient, directive: { presets: [{ presetId, expectedRevision: revision, replacement: sealed }], snapshots: [] },
    }))).toEqual({ status: 'applied' });
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(publicKey, signing) } });
    await enrollE2eeFixtureAccount(account.id, recoverySecret);
    const preset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const input = {
        selection: { kind: 'preset' as const, homeId, id: presetId, revision: preset.revision },
        homeFunding: { kind: 'home' as const, size: 'small' as const },
    };
    const requestId = randomUUID();
    const policy = resolveTerminalAuthRequestPolicyFromEnv(process.env);
    const authClock = { earliestMs: 0 };
    if (!harness) throw new Error('Expected the Home SQLite harness');
    const storageRoot = harness.baseDir;
    const host = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;
    if (!host) throw new Error('The hosted pairing fixture needs a non-loopback IPv4 interface');
    const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [host] });
    try {
        const [cert, key] = await Promise.all([readFile(tls.leafCertificatePath), readFile(tls.privateKeyPath)]);
        await withAuthenticatedTestApp(async app => {
            registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy: policy,
                isTerminalAuthExpired: createdAt => terminalAuthRequestExpiresAt(createdAt, policy) <= Math.max(authClock.earliestMs, Date.now()) });
            registerAccountEncryptionRoutes(app);
            registerAccountProfileRoute(app);
            await machinesRoutes(app);
            featuresRoutes(app, { homeConnectionDescriptorContinuityStore: createFileHomeConnectionDescriptorContinuityStore(join(storageRoot, 'descriptor.json')) });
        }, async app => {
            const url = await app.listen({ host, port: 0 });
            process.env.HAPPIER_CANONICAL_SERVER_URL = url;
            process.env.HAPPIER_PUBLIC_SERVER_URL = url;
            let guestAuthWait = Promise.withResolvers<void>();
            web.state.sourceGuest = { storageRoot, caCertificatePath: tls.caCertificatePath, onAuthWait: () => guestAuthWait.resolve() };
            // The offer stays closed until the sealed Start continuation also exists.
            const { machine } = await admitManagedAcquire({ requesterAccountId: account.id, custodianAccountId: account.id,
                homeCreation: {}, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, input }),
                input: { requestId, input, continuationPresent: false },
            });
            const read = (includeForegroundPairing = true) => post(managedMachineActionEndpointPathV1('machines.managed.get'), {
                homeId, managedId: machine.id, ...(includeForegroundPairing ? { includeForegroundPairing: true } : {}),
            });
            const pairing = async (previousTerminalAuthRequestId?: string) => {
                // The worker has published pairing before it asks the guest to await approval.
                await Promise.race([guestAuthWait.promise, worker.settled()]);
                guestAuthWait = Promise.withResolvers<void>();
                const result = await read();
                expect(result.status).toBe(200);
                expect((await row(machine.id)).allocation, errors()).toBe('bound');
                expect(result.body, errors()).toHaveProperty('foregroundPairing');
                const current = ManagedForegroundPairingV1Schema.parse(result.body.foregroundPairing);
                expect(current.terminalAuthRequestId).not.toBe(previousTerminalAuthRequestId);
                return current;
            };
            const expiresAt = async (current: ManagedForegroundPairingV1) => terminalAuthRequestExpiresAt(
                (await db.terminalAuthRequest.findUniqueOrThrow({ where: { id: current.terminalAuthRequestId } })).createdAt, policy);
            const approve = async (current: ManagedForegroundPairingV1, verifyRefusals = false) => {
                const { approveHostedManagedTerminalPairing } = await loadHostedPairingSigner();
                const routes: Array<{ path: string; status: number; pairingStatus?: string }> = [];
                function request(path: string, init?: RequestInit): Promise<Response>;
                function request<T>(path: string, init: RequestInit | undefined, options: ServerFetchOptions | undefined,
                    consumeResponse: (response: Response) => Promise<T>): Promise<T>;
                async function request<T>(path: string, init?: RequestInit, _options?: ServerFetchOptions,
                    consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
                    if (verifyRefusals && path === '/v1/auth/response' && typeof init?.body === 'string') {
                        await expectHostedForegroundPairingRefusals({ app, body: init.body, headers: init.headers, requestingAccountId: account.id });
                    }
                    const response = await app.inject({ method: init?.method === 'POST' ? 'POST' : 'GET', url: path,
                        headers: Object.fromEntries(new Headers(init?.headers)),
                        ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
                    const pathname = path.split('?')[0]!;
                    routes.push({ path: pathname, status: response.statusCode, ...(pathname === '/v1/auth/request/status'
                        ? { pairingStatus: response.json().status } : {}) });
                    const reply = new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
                    return consumeResponse ? await consumeResponse(reply) : reply;
                }
                const outcome = await approveHostedManagedTerminalPairing({
                    target: { homeServerIdentityId: homeId, createRequest: () => request },
                    targetCredentials: { token, secret: Buffer.from(recoverySecret).toString('base64url') },
                    accountId: account.id, managedId: machine.id, pairing: current,
                });
                if (verifyRefusals && outcome.status === 'not_found') {
                    const remainingMs = (await expiresAt(current).catch(() => 0)) - Date.now();
                    throw new Error(`The App pairing request disappeared (${remainingMs} ms remaining): ${JSON.stringify(routes)}`);
                }
                return outcome;
            };
            const open = async () => {
                const answer = (await read(false)).body;
                const content = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection: answer.presetContent,
                    openDataKey: async envelope => await openDataKey(envelope, 'machine-preset') });
                if (!content) throw new Error('Expected the App to open the sealed content');
                return hydrateManagedOpaquePresetMachineV1({ machine: answer.machine, opened: content });
            };
            await run({ ...home, managedId: machine.id, authClock, read, pairing, expiresAt, approve, open });
        }, { authentication: 'real', https: { cert, key } });
    } finally {
        await tls.cleanup();
    }
}

it('pairs the bound native rental with the requesting App and enrolls only that Restricted computer', async () => {
    await withEncryptedNativeGuest(async ({ account, managedId, row, lease, web, read, pairing, approve, open, power, look, errors }) => {
        const [observed] = await Promise.all([pairing(), loadHostedPairingSigner()]);
        const unrequested = await read(false);
        expect(unrequested.status).toBe(200);
        expect(unrequested.body).not.toHaveProperty('foregroundPairing');
        await expect(approve(observed, true)).resolves.toMatchObject({ status: 'approved', machineId: observed.machineId });
        await worker.settled();
        const enrolled = await row(managedId);
        expect(enrolled.enrolledMachineId, errors()).toBe(deriveManagedRestrictedMachineIdV1({ homeId, accountId: account.id,
            managedId, installationId: observed.installationId }));
        expect(await db.machine.findUniqueOrThrow({ where: { id: enrolled.enrolledMachineId! } })).toMatchObject({ accessClass: 'restricted' });
        expect(await lease(managedId)).toMatchObject({ provider: 'first', providerResourceId: 'sandbox-1', status: 'running' });
        expect(web.sandboxes.size).toBe(1);
        expect((await read()).body).not.toHaveProperty('foregroundPairing');
        // The preset names no provider: the person can stop, start and delete the computer only because the Home says what it made.
        const made = { launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } }, resource: { value: { sandboxId: 'sandbox-1' } } };
        expect(await open()).toMatchObject({ ...made, desired: 'start' });
        expect((await power(managedId, 'stop')).status).toBe(200);
        await look(managedId);
        expect(await open()).toMatchObject({ ...made, desired: 'stop' });
    });
}, 240_000);

it('replaces an unclaimed native pairing on worker restart while keeping the same rental', async () => {
    await withEncryptedNativeGuest(async ({ managedId, lease, row, web, startWorker, pairing, expiresAt, approve, errors }) => {
        const [original] = await Promise.all([pairing(), loadHostedPairingSigner()]);
        const originalExpiry = await expiresAt(original);
        const originalLease = await lease(managedId);
        await worker.stop();
        startWorker();

        const current = await pairing(original.terminalAuthRequestId);
        expect(current).toMatchObject({ installationId: original.installationId, machineId: original.machineId, requestId: original.requestId });
        expect(current.publicKeyHex).not.toBe(original.publicKeyHex);
        expect(await expiresAt(current)).toBe(originalExpiry);
        expect(Date.now()).toBeLessThan(originalExpiry);
        await expect(approve(original)).resolves.toMatchObject({ status: 'not_found' });
        await expect(approve(current)).resolves.toMatchObject({ status: 'approved', machineId: current.machineId });
        await worker.settled();
        expect((await row(managedId)).enrolledMachineId, errors()).toBe(current.machineId);
        expect(await lease(managedId)).toMatchObject({ id: originalLease.id, providerResourceId: originalLease.providerResourceId, status: 'running' });
        expect(web.state.created).toBe(1);
    });
}, 120_000);

it('ends an unapproved native rental when the requesting App leaves and pairing expires', async () => {
    await withEncryptedNativeGuest(async ({ managedId, row, lease, web, errors, read, pairing, expiresAt, authClock }) => {
        const original = await pairing();
        authClock.earliestMs = await expiresAt(original);
        await worker.settled();
        const result = await read();
        expect(result.status).toBe(200);
        expect(result.body, errors()).toMatchObject({ machine: { homeCreation: { errorCode: 'auth_request_expired' } } });
        expect(result.body).not.toHaveProperty('foregroundPairing');
        expect(await row(managedId)).toMatchObject({ enrolledMachineId: null, allocation: 'confirmed-absent' });
        expect(web.sandboxes.size).toBe(0);
        expect(await lease(managedId)).toMatchObject({ status: 'failed', endedAt: expect.any(Date) });
    });
}, 60_000);

it('removes a computer that its person stops before their App connected it', async () => {
    await withEncryptedNativeGuest(async ({ managedId, row, lease, web, errors, read, pairing, power }) => {
        await pairing();
        expect((await power(managedId, 'stop')).status).toBe(200);
        // Nobody can use this computer any more, so it doesn't run on at the operator's cost.
        await vi.waitFor(async () => {
            expect(web.sandboxes.size, errors()).toBe(0);
            expect(await row(managedId)).toMatchObject({ enrolledMachineId: null, allocation: 'confirmed-absent' });
        }, { timeout: 20_000 });
        const { body } = await read();
        expect(body).toMatchObject({ machine: { homeCreation: { errorCode: 'creation_canceled' } } });
        expect(body).not.toHaveProperty('foregroundPairing');
        expect(await lease(managedId)).toMatchObject({ endedAt: expect.any(Date) });
    });
}, 60_000);

it('withdraws expired native pairing when the worker restarts before the provider deletes the rental', async () => {
    await withEncryptedNativeGuest(async ({ managedId, row, lease, net, web, errors, read, pairing, expiresAt, startWorker }) => {
        const original = await pairing();
        const originalExpiry = await expiresAt(original);
        const providerResourceId = (await lease(managedId)).providerResourceId;
        await worker.stop();

        let deleting = false;
        let nativeProbeAttempted = false;
        const deleteAllowed = Promise.withResolvers<void>();
        net.before = async (path, init) => {
            if (path === '/process.Process/Start') {
                nativeProbeAttempted = true;
                throw new TypeError('fetch failed');
            }
            if (path === '/sandboxes/' + providerResourceId && init?.method === 'DELETE') {
                deleting = true;
                await deleteAllowed.promise;
            }
        };
        vi.setSystemTime(new Date(originalExpiry));
        try {
            startWorker();
            await vi.waitFor(async () => {
                const result = await read();
                expect(result.status).toBe(200);
                expect(result.body, errors()).toMatchObject({ machine: { homeCreation: { errorCode: 'auth_request_expired' } } });
                expect(result.body).not.toHaveProperty('foregroundPairing');
            }, { timeout: 20_000 });
            expect(nativeProbeAttempted).toBe(false);
            await vi.waitFor(() => expect(deleting).toBe(true));
            expect(web.sandboxes.size).toBe(1);
            expect(Boolean(readHostedForegroundPairingBinding(await row(managedId))?.sealedPairing)).toBe(false);
        } finally {
            deleteAllowed.resolve();
            vi.useRealTimers();
        }
        await vi.waitFor(async () => {
            expect(await row(managedId)).toMatchObject({ enrolledMachineId: null, allocation: 'confirmed-absent' });
            expect(web.sandboxes.size).toBe(0);
        }, { timeout: 20_000 });
        expect(await lease(managedId)).toMatchObject({ status: 'failed', endedAt: expect.any(Date) });
    });
}, 60_000);

it('offers exact provider sizes and admits an ordinary Home Start using only a direct provider', async () => {
    const direct = entry('direct', { allowedSizes: ['small'] });
    const rented = entry('rented', { allowedSizes: ['standard'] });
    const { account, configure, offer, press, lease } = await openHome([direct]);
    const seed = deriveAccountSigningSeedV2(randomBytes(32));
    try {
        const terms = {
            v: 1, brokerId: 'broker-test', homeId, accountId: account.id, entryId: randomUUID(), entryVersion: 1,
            ref: { service: { pluginId: provider.pluginId, localId: 'rental-account' }, accountId: account.id },
            authenticationModeId: 'token', destination: null, settings: { rental: { authority: 'operator', provider: rented } },
            ownerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url'),
            sealedSecretDigest: randomBytes(32).toString('base64url'),
        } satisfies BrokerEntryV1;
        const signature = Buffer.from(await signAccountMlDsa65(createBrokerEntrySigningInputV1(terms), seed, randomBytes)).toString('base64url');
        const broker = { entryDigest: computeBrokerEntryDigestV1(terms), signedEntry: { entry: terms, signature } };
        configure([{ ...rented, broker }, direct, entry('withdrawn', { allowedSizes: ['large'], broker: { ...broker, withdrawn: true } })]);
        expect(await offer()).toMatchObject({ sizes: ['small', 'standard'] });
        expect(await offer()).not.toHaveProperty('providers');
        const optedIn = await offer(BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1) as CloudComputerOfferV1;
        expect(optedIn.providers?.map(choice => ({ providerId: choice.providerId, sizes: choice.sizes, entryDigest: choice.entryDigest }))).toEqual([
            { providerId: 'rented', entryDigest: broker.entryDigest, sizes: ['standard'] },
            { providerId: 'direct', sizes: ['small'] },
        ]);

        await worker.stop();
        configure([{ ...rented, allowedSizes: ['small'], broker }, direct]);
        const started = await press();
        expect(started.status).toBe(200);
        expect((await lease(started.body.machine.id)).provider).toBe(direct.id);
    } finally {
        seed.fill(0);
    }
}, 60_000);

it.each(['e2ee', 'plain'] as const)('offers a Broker-held Team provider and reserves only the %s member’s Team funding', async (encryptionMode) => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const team = await db.team.create({ data: { name: 'Renting Team', paidSeats: 2 } });
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee' } });
    const { account: member, offer, press, lease, token } = await openHome([], undefined, {}, { teamId: team.id });
    await worker.stop();
    await db.account.update({ where: { id: member.id }, data: { plan: 'pro', planSource: 'admin', encryptionMode } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: owner.id, role: 'owner' },
        { teamId: team.id, accountId: member.id, role: 'member' },
    ] });
    const offered = entry(randomUUID(), { allowedSizes: ['small'], standardHourUsd: 1 });
    const seed = deriveAccountSigningSeedV2(randomBytes(32));
    try {
        const terms = {
            v: 1, brokerId: 'broker-test', homeId, accountId: owner.id, entryId: offered.id, entryVersion: 1,
            ref: { service: { pluginId: offered.provider.pluginId, localId: 'rental-account' }, accountId: offered.id },
            authenticationModeId: 'token', destination: null,
            ownerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url'),
            sealedSecretDigest: randomBytes(32).toString('base64url'),
            settings: { rentalTeamId: team.id, rental: { authority: 'team', provider: offered } },
        } satisfies BrokerEntryV1;
        const signature = Buffer.from(await signAccountMlDsa65(createBrokerEntrySigningInputV1(terms), seed, randomBytes)).toString('base64url');
        const entryDigest = computeBrokerEntryDigestV1(terms);
        await db.teamComputeProvider.create({ data: { id: offered.id, teamId: team.id, position: 0, revision: 1,
            entry: { ...offered, broker: { entryDigest, signedEntry: { entry: terms, signature } } },
            encryptedSecrets: new Uint8Array() } });

        const advertised = CloudComputerOfferV1Schema.parse(await offer(BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1));
        expect(advertised).toMatchObject({
            encryptedStartReady: true,
            sources: expect.arrayContaining([expect.objectContaining({ team: { id: team.id, name: team.name }, directTeamProviderSizes: ['small'] })]),
            providers: [{ providerId: offered.id, entryDigest, sizes: ['small'] }],
        });
        expect(await offer()).not.toHaveProperty('providers');
        if (encryptionMode === 'plain') {
            const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
            installVitestRnShim();
            const native = await import('react-native');
            if (!('Platform' in native) || !native.Platform || typeof native.Platform !== 'object') {
                throw new Error('Expected the App platform boundary');
            }
            const { Platform } = native;
            const { createDesktopSecureStorageBoundary } = await import('../../../../ui/sources/dev/testkit/mocks/desktopSecureStorage');
            const { withInstalledBrokerJobSigningSeed } = await import('../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
            const { prepareInstalledUiBrokerRentalStart } = await import('../../../../ui/sources/sync/api/machines/brokerRentalAccountStart');
            const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
            Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
            vi.stubGlobal('location', new URL('http://tauri.localhost/'));
            vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
            const brokerOrigin = 'https://broker.example.test';
            process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = brokerOrigin;
            process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN = 'fixture-token';
            try {
                const actor = { homeId, accountId: member.id, credentials: { token }, encryptionMode: 'plain' as const, isCurrent: () => true };
                await withInstalledBrokerJobSigningSeed(actor, true, async () => {});
                const homeOrigin = 'https://home.example.test';
                const home = HomeConnectionDescriptorV1Schema.parse({ v: 1, revision: 1, homeServerIdentityId: homeId,
                    canonicalServerUrl: homeOrigin, endpoints: [{ kind: 'https', url: homeOrigin }] });
                const recipient = await createXWingDraft11Recipient(randomBytes(32));
                const pin = { homeId, homeOrigin, brokerId: terms.brokerId, proofLifetimeMs: 55_000,
                    rentalReceiptPublicKey: terms.ownerSigningPublicKey,
                    wrappingKey: { keyId: 'fixture-key', publicKey: Buffer.from(recipient.publicKey).toString('base64url') } };
                const operationId = randomUUID();
                const funding = { kind: 'home', teamId: team.id, size: 'small' } as const;
                const brokerRental = await prepareInstalledUiBrokerRentalStart(actor, {
                    pin, home, providers: advertised.providers ?? [], funding, operationId,
                });
                if (!brokerRental) throw new Error('Expected the App to sign the advertised Team provider');
                const routed: Array<{ managedId: string; entryDigest: string }> = [];
                vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
                    if (new URL(url).origin !== brokerOrigin) throw new Error('Unexpected request');
                    const job = BrokerJobV1Schema.parse(JSON.parse(String(init?.body)));
                    if (!job.rentalRouting) throw new Error('Missing Home hold');
                    routed.push(job.rentalRouting);
                    return Response.json({ ok: true, result: { managedId: job.rentalRouting.managedId, endsAt: null, sealedAnswer: 'fixture-receipt' } });
                });
                const outcome = await press({ homeFunding: funding, brokerRental }, operationId);
                expect(outcome.status, JSON.stringify(outcome.body)).toBe(200);
                expect(routed).toEqual([expect.objectContaining({ entryDigest })]);
                expect(await lease(routed[0]!.managedId)).toMatchObject({
                    accountId: member.id, teamId: team.id, provider: offered.id, status: 'running', reservedCredits: 0,
                });
                const ssh = { ...offered, provider: { pluginId: 'happier.machine.digitalocean', localId: 'digitalocean' } };
                const sshTerms = { ...terms, entryVersion: 2, ref: { ...terms.ref, service: { ...terms.ref.service, pluginId: ssh.provider.pluginId } },
                    settings: { ...terms.settings, rental: { authority: 'team', provider: ssh } } } satisfies BrokerEntryV1;
                const sshSignature = Buffer.from(await signAccountMlDsa65(createBrokerEntrySigningInputV1(sshTerms), seed, randomBytes)).toString('base64url');
                await db.teamComputeProvider.update({ where: { id: offered.id }, data: { revision: 2, entry: {
                    ...ssh, broker: { entryDigest: computeBrokerEntryDigestV1(sshTerms), signedEntry: { entry: sshTerms, signature: sshSignature } },
                } } });
                expect(await offer(BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1)).toMatchObject({
                    encryptedStartReady: false, sizes: [], sources: [],
                });
            } finally {
                vi.unstubAllGlobals();
                if (platform) Object.defineProperty(Platform, 'OS', platform);
            }
            return;
        }
        const routedIds: string[] = [];
        const run = (digest = entryDigest) => routeHomeBrokerRentalHold({ homeId, accountId: member.id, operationId: randomUUID(),
            entries: [{ providerId: offered.id, entryDigest: digest }], funding: { kind: 'home', teamId: team.id, size: 'small' },
            retention: { kind: 'run', endsAt: Date.now() + 120_000 },
        }, new AbortController().signal, {
            admitInTx: async () => {},
            submit: async ({ managedId }) => { routedIds.push(managedId); return { status: 200, body: {} }; },
            onDefiniteAbsenceInTx: async () => {},
        });
        const started = await run();
        expect(started).toMatchObject({ hold: { accountId: member.id, teamId: team.id, provider: offered.id } });
        if (!started.hold) throw new Error('Expected the Team rental to have a hold');
        const { hold } = started;
        await recordHomeBrokerRentalLease(homeId, hold, true);

        const successor = { ...terms, entryVersion: 2, sealedSecretDigest: randomBytes(32).toString('base64url') };
        const successorDigest = computeBrokerEntryDigestV1(successor);
        const successorSignature = Buffer.from(await signAccountMlDsa65(createBrokerEntrySigningInputV1(successor), seed, randomBytes)).toString('base64url');
        const replacement = { ...offered, broker: { entryDigest: successorDigest, signedEntry: { entry: successor, signature: successorSignature } } };
        await db.teamComputeProvider.update({ where: { id: offered.id }, data: { entry: replacement, revision: 2 } });

        const nextPaidEnd = hold.expiresAt.getTime() + 60_000;
        const renew = (ifExpiresAt: Date, latestEndAt: number) => inTx(tx => extendHostedSandboxLeaseInTx(tx, {
            managedMachineId: hold.managedMachineId, now: hold.expiresAt, ifExpiresAt, latestEndAt,
        }));
        await expect(renew(hold.expiresAt, nextPaidEnd)).resolves.toEqual({ expiresAt: new Date(nextPaidEnd) });
        await expect(renew(hold.expiresAt, nextPaidEnd + 60_000)).resolves.toEqual({ expiresAt: new Date(nextPaidEnd) });
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: hold.id } })).toMatchObject({
            status: 'running', expiresAt: new Date(nextPaidEnd), resource: { entryDigest },
        });
        await expect(run()).rejects.toMatchObject({ code: 'broker_rental_entry_changed' });
        await expect(run(successorDigest)).resolves.toMatchObject({ provider: { entryDigest: successorDigest } });

        await db.teamComputeProvider.update({ where: { id: offered.id }, data: {
            entry: { ...replacement, broker: { ...replacement.broker, withdrawn: true } }, revision: 3,
        } });
        await expect(renew(new Date(nextPaidEnd), nextPaidEnd + 60_000)).rejects.toMatchObject({ code: 'lease_unavailable' });
        await db.teamComputeProvider.update({ where: { id: offered.id }, data: { entry: replacement, revision: 4 } });
        await db.team.update({ where: { id: team.id }, data: {
            managedDefaults: { computeMemberLimit: { revision: 1, standardHoursPerMemberPerMonth: null, payerSpendLimits: { dailySpendUsd: 0 } } },
        } });
        await expect(run(successorDigest)).rejects.toMatchObject({ code: 'spend_limit_reached' });
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: member.id } });
        await expect(run(successorDigest)).rejects.toMatchObject({ code: 'insufficient_credits' });
        expect(routedIds).toHaveLength(2);
        expect(await db.hostedSandboxLease.count()).toBe(2);
    } finally {
        seed.fill(0);
    }
}, 60_000);

it.each(['full', 'paused', 'second-refuses', 'unknown'] as const)(
    'routes a signed order with %s outcomes through at most one fallback', async scenario => {
        const first = entry('first', { allowedSizes: ['small'], standardHourUsd: 1 });
        const skipped = entry('skipped', { allowedSizes: ['small'], standardHourUsd: 1, machinesAtOnce: 1 });
        const last = entry('last', { allowedSizes: ['small'], standardHourUsd: 1 });
        const extra = entry('extra', { allowedSizes: ['small'], standardHourUsd: 1 });
        const { account, configure, lease } = await openHome([first, skipped, last, extra]);
        await worker.stop();
        const seed = deriveAccountSigningSeedV2(randomBytes(32));
        try {
            const ownerSigningPublicKey = Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url');
            const providers = await Promise.all([first, skipped, last, extra].map(async provider => {
                const terms = {
                    v: 1, brokerId: 'broker-test', homeId, accountId: account.id, entryId: randomUUID(), entryVersion: 1,
                    ref: { service: { pluginId: provider.provider.pluginId, localId: 'rental-account' }, accountId: account.id },
                    authenticationModeId: 'token', destination: null, ownerSigningPublicKey,
                    sealedSecretDigest: randomBytes(32).toString('base64url'), settings: { rental: { authority: 'operator', provider } },
                } satisfies BrokerEntryV1;
                const signature = Buffer.from(await signAccountMlDsa65(createBrokerEntrySigningInputV1(terms), seed, randomBytes)).toString('base64url');
                return { ...provider, broker: { entryDigest: computeBrokerEntryDigestV1(terms), signedEntry: { entry: terms, signature } } };
            }));
            configure(providers.map(p => p.id === skipped.id && scenario !== 'full' ? { ...p, state: 'paused' } : p));
            if (scenario === 'full') {
                const other = await db.account.create({ data: { encryptionMode: 'plain' } });
                await reserveHostedSandboxLease({ accountId: other.id, managedMachineId: randomUUID(), provider: skipped.id,
                    resourceTier: 'standard_2vcpu_4gb', now: new Date() });
            }
            const operationId = randomUUID();
            const routes: typeof providers[number]['id'][] = [];
            const managedIds: string[] = [];
            const firstRefusal = { ...brokerFailure('provider_unavailable'), details: { canTryNextEntry: true } };
            const lastRefusal = { ...brokerFailure('billing_required'), details: { canTryNextEntry: true } };
            const endsAt = Date.now() + 120_000;
            const run = () => routeHomeBrokerRentalHold({ homeId, accountId: account.id, operationId,
                entries: providers.map(({ id: providerId, broker: { entryDigest } }) => ({ providerId, entryDigest })),
                funding: { kind: 'home', size: 'small' }, retention: { kind: 'run', endsAt },
            }, new AbortController().signal, {
                admitInTx: async () => {},
                submit: async ({ entryDigest, managedId }) => {
                    const chosen = providers.find(p => p.broker.entryDigest === entryDigest)!.id;
                    routes.push(chosen);
                    managedIds.push(managedId);
                    if (chosen === first.id) return scenario === 'unknown'
                        ? { status: 503, body: brokerFailure('broker_operation_unavailable') }
                        : { status: 409, body: firstRefusal };
                    if (chosen === last.id && scenario === 'second-refuses') return { status: 409, body: lastRefusal };
                    return { status: 200, body: { managedId, endsAt } };
                },
                onDefiniteAbsenceInTx: async () => {},
            });
            const outcome = await run();
            expect(routes).toEqual(scenario === 'unknown' ? [first.id] : [first.id, last.id]);
            expect(await lease(managedIds[0]!)).toMatchObject(scenario === 'unknown'
                ? { status: 'reserved', endedAt: null, startedAt: null }
                : { status: 'failed', endedAt: expect.any(Date), startedAt: null, settledCredits: 0 });
            if (scenario === 'unknown') {
                expect(outcome.response.status).toBe(503);
            } else if (scenario === 'second-refuses') {
                expect(outcome.response).toEqual({ status: 409, body: lastRefusal });
                expect((await run()).response).toEqual(outcome.response);
                expect(routes).toEqual([first.id, last.id]);
                expect(await lease(managedIds[1]!)).toMatchObject({ status: 'failed', endedAt: expect.any(Date), startedAt: null });
            } else {
                expect(outcome.response).toEqual({ status: 200, body: { managedId: managedIds[1], endsAt } });
                if (!outcome.hold) throw new Error('Expected the fallback hold');
                await recordHomeBrokerRentalLease(homeId, outcome.hold, true);
                const running = await lease(managedIds[1]!);
                expect(running).toMatchObject({ status: 'running', startedAt: expect.any(Date), endedAt: null });
                const endedAt = new Date(running.startedAt!.getTime() + 60_000);
                const settled = await inTx(tx => settleHostedSandboxLeaseInTx(tx, {
                    leaseId: running.id, fenceToken: running.fenceToken, endedAt, status: 'settled',
                }));
                expect(settled.endedAt).toEqual(endedAt);
                expect(settled.settledCredits).toBeGreaterThan(0);
                const spend = await db.sandboxCreditEntry.findMany({ where: {
                    accountId: account.id, bucket: { in: providers.map(({ id }) => id) },
                }, select: { bucket: true } });
                expect(spend).toEqual([{ bucket: last.id }]);
            }
        } finally {
            seed.fill(0);
        }
    }, 60_000);

it('releases the Home hold on a definitive old guest refusal without trying another provider', async () => {
    const { account, configure, lease } = await openHome([]);
    await worker.stop();
    const first = entry('first', { allowedSizes: ['small'], standardHourUsd: 1 });
    const second = entry('second', { allowedSizes: ['small'], standardHourUsd: 1 });
    const seed = deriveAccountSigningSeedV2(randomBytes(32));
    try {
        const ownerSigningPublicKey = Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url');
        const providers = await Promise.all([first, second].map(async provider => {
            const terms = {
                v: 1, brokerId: 'broker-test', homeId, accountId: account.id, entryId: randomUUID(), entryVersion: 1,
                ref: { service: { pluginId: provider.provider.pluginId, localId: 'rental-account' }, accountId: account.id },
                authenticationModeId: 'token', destination: null, ownerSigningPublicKey,
                sealedSecretDigest: randomBytes(32).toString('base64url'), settings: { rental: { authority: 'operator', provider } },
            } satisfies BrokerEntryV1;
            const signature = Buffer.from(await signAccountMlDsa65(createBrokerEntrySigningInputV1(terms), seed, randomBytes)).toString('base64url');
            return { ...provider, broker: { entryDigest: computeBrokerEntryDigestV1(terms), signedEntry: { entry: terms, signature } } };
        }));
        configure(providers);
        const operationId = randomUUID();
        const refusal = { ...brokerFailure('remote_cli_update_required'), details: { definiteAbsence: true } };
        const routedIds: string[] = [];
        const canceledIds: string[] = [];
        const run = () => routeHomeBrokerRentalHold({ homeId, accountId: account.id, operationId,
            entries: providers.map(({ id: providerId, broker: { entryDigest } }) => ({ providerId, entryDigest })),
            funding: { kind: 'home', size: 'small' }, retention: { kind: 'run', endsAt: Date.now() + 120_000 },
        }, new AbortController().signal, {
            admitInTx: async () => {},
            submit: async ({ managedId }) => { routedIds.push(managedId); return { status: 409, body: refusal }; },
            onDefiniteAbsenceInTx: async (_tx, managedId) => { canceledIds.push(managedId); },
        });
        for (const edit of [
            { standardHourUsd: 2 },
            { allowedSizes: ['standard'] as const },
            { monthlySpendUsd: 1, machinesAtOnce: 1 },
        ]) {
            configure(providers.map(provider => ({ ...provider, ...edit, allowedSizes: [...(edit.allowedSizes ?? provider.allowedSizes ?? [])] })));
            await expect(run()).rejects.toMatchObject({ code: 'broker_rental_entry_changed' });
            expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
            expect(routedIds).toEqual([]);
        }
        configure(providers);
        expect((await run()).response).toEqual({ status: 409, body: refusal });
        expect((await run()).response).toEqual({ status: 409, body: refusal });
        expect(routedIds).toHaveLength(1);
        const [managedId] = routedIds;
        expect(canceledIds).toEqual([managedId]);
        expect(await lease(managedId!)).toMatchObject({ status: 'failed', endedAt: expect.any(Date) });
        expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(1);
    } finally {
        seed.fill(0);
    }
}, 60_000);

it.each(['spend_limit_reached', 'concurrent_computer_limit_reached'] as const)(
    'keeps the name of a Team without fallback hours when its provider reports %s', async code => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const team = await db.team.create({ data: { name: 'Paying Team', paidSeats: 2 } });
        const { account, offer } = await openHome([], undefined, {}, { teamId: team.id });
        await worker.stop();
        await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
        const providerEntry = entry('team-provider', code === 'spend_limit_reached'
            ? { allowedSizes: ['small'], standardHourUsd: 1, monthlySpendUsd: 0 }
            : { allowedSizes: ['small'], machinesAtOnce: 1 });
        await db.teamComputeProvider.create({ data: { id: providerEntry.id, teamId: team.id, position: 0, revision: 1,
            entry: providerEntry, encryptedSecrets: sealTeamComputeProviderKey(team.id, providerEntry.id, 'provider-key') } });
        if (code === 'concurrent_computer_limit_reached') {
            await reserveHostedSandboxLease({ accountId: account.id, teamId: team.id, suppliedByTeam: true,
                managedMachineId: randomUUID(), provider: providerEntry.id, resourceTier: 'standard_2vcpu_4gb', now: new Date() });
        }
        expect(await offer(BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1 + '&teamFundingRefusals=1')).toMatchObject({
            sources: [], teamFundingRefusals: [{ team: { id: team.id, name: team.name }, code }],
        });
    }, 60_000);

it('answers whether the Home is ready for an encrypted cloud computer when asked', async () => {
    const ssh = entry('ssh', { provider: { pluginId: 'happier.machine.digitalocean', localId: 'digitalocean' } });
    const e2b = entry('e2b');
    const boat = entry('boat', { provider: { pluginId: 'happier.machine.boat', localId: 'boat' } });
    const { account, offer, configure } = await openHome([ssh, e2b, boat]);
    const directPath = CLOUD_COMPUTER_OFFER_PATH_V1 + '?funding=direct';
    const readinessPath = directPath + '&encryptedStartReadiness=1';
    configure([ssh]);
    const plainOffer = await offer(directPath);
    expect(plainOffer).toMatchObject({ sizes: ['small'] });
    expect(await offer(readinessPath)).toEqual(plainOffer);

    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    configure([ssh, e2b, boat]);
    expect(await offer()).not.toHaveProperty('encryptedStartReady');
    expect(await offer(readinessPath)).toMatchObject({ sizes: expect.arrayContaining(['small']), encryptedStartReady: true });
    configure([boat]);
    expect(await offer(readinessPath)).toMatchObject({ sizes: expect.arrayContaining(['small']), encryptedStartReady: true });
    configure([ssh]);
    expect(await offer()).toMatchObject({ sizes: ['small'] });
    expect(await offer(readinessPath)).toEqual({ sizes: [], sources: [], encryptedStartReady: false });
}, 60_000);

it('refuses to create a cloud computer for an encrypted Account from an unsealed preset', async () => {
    const { account, web, press } = await openHome([entry('first')]);
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    expect(await press()).toMatchObject({ status: 409, body: { code: 'acquisition_disabled' } });
    expect(await db.managedMachine.count()).toBe(0);
    expect(web.calls).toEqual([]);
}, 60_000);

it('lets a person encrypt their Account once their computer is deleted, and then leaves that computer alone', async () => {
    const { account, web, press, signedIn, row, lease, control, look, offer, post, errors, clock } = await openHome([entry('first')], { who: 'everyone', standardHoursPerPersonPerMonth: 5 });
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    clock.ahead = 10 * 60_000;
    const recoverySecret = tweetnacl.randomBytes(32);
    const contentKeys = tweetnacl.box.keyPair();
    const { recipient } = await createConversionRecipientFixture(account.id, recoverySecret);
    const toMode = 'e2ee' as const;
    const convert = async () => await inTx(async tx => {
        const inventory = await readAccountManagedMachinePresetEncryptionMigrationInventoryInTx(tx, { accountId: account.id });
        const seal = async ({ presetId, content }: (typeof inventory.presets | typeof inventory.snapshots)[number]) => (await transitionManagedMachinePresetContentEncryptionModeV1({
            presetId, fromMode: 'plain', toMode, source: { content, recipientEnvelope: null }, accountId: account.id,
            targetContentPublicKey: contentKeys.publicKey, targetAccountRecipient: recipient, randomBytes: tweetnacl.randomBytes }))!;
        const presets = await Promise.all(inventory.presets.map(async item => ({ presetId: item.presetId, expectedRevision: item.expectedRevision, replacement: await seal(item) })));
        const snapshots = await Promise.all(inventory.snapshots.map(async item => ({ managedId: item.managedId, presetId: item.presetId,
            expectedContentEncryptionMode: item.contentEncryptionMode, expectedContent: item.content, expectedRecipientEnvelope: item.recipientEnvelope, replacement: await seal(item) })));
        return await migrateAccountManagedMachinePresetsForModeInTx(tx, { accountId: account.id, fromMode: 'plain', toMode,
            ownerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentKeys.publicKey), targetRecipient: recipient, directive: { presets, snapshots } });
    });
    expect(await convert()).toEqual({ status: 'home_computers_present' });
    expect((await control(id, 'delete', { intent: 'delete', reviewedDependencies: true })).status).toBe(200);
    await vi.waitFor(async () => { expect(await row(id), errors()).toMatchObject({ allocation: 'confirmed-absent' }); }, { timeout: 20_000 });
    await worker.settled();
    const left = await offer();
    expect(left).toMatchObject({ sources: [{ includedMillicredits: 5_000 }] });
    expect((left as { sources: { availableMillicredits: number }[] }).sources[0]!.availableMillicredits).toBeLessThan(5_000);
    const closed = await lease(id);

    expect(await convert()).toEqual({ status: 'applied' });
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    const calls = web.calls.length;
    const before = errors();
    clock.ahead = 24 * 60 * 60_000;
    await look(id);
    expect(web.calls.length).toBe(calls);
    expect(errors()).toBe(before);
    expect(await lease(id)).toEqual(closed);
    expect((await post(managedMachineActionEndpointPathV1('machines.managed.list'), { homeId })).status).toBe(200);
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
    expect(await offer()).toEqual(left);
}, 90_000);

it('keeps the hours of a person\'s own plan and of each of their Teams apart', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const [paying, other] = await Promise.all(['Paying', 'Other'].map(name => db.team.create({ data: { name, paidSeats: 2 } })));
    const { account, press, signedIn, lease, offer, clock, look, row, web } = await openHome([entry('first')], undefined, {}, { teamId: paying!.id });
    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin' } });
    for (const team of [paying!, other!]) await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
    const full = { includedMillicredits: 30_000, availableMillicredits: 30_000 };
    const named = ({ id, name }: { id: string; name: string }) => ({ team: { id, name } });
    const byTeam = (sources: Partial<CloudComputerOfferV1['sources'][number]>[]) => sources.toSorted((left, right) => (left.team?.id ?? '').localeCompare(right.team?.id ?? ''));
    expect(await offer()).toEqual({ sizes: expect.arrayContaining(['small']), sources: byTeam([full, { ...full, ...named(paying!) }, { ...full, ...named(other!) }]) });

    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    expect(await lease(id)).toMatchObject({ teamId: paying!.id, reservedCredits: 500 });
    expect(await offer()).toMatchObject({ sources: byTeam([full, { ...named(paying!), availableMillicredits: 29_500 }, { ...full, ...named(other!) }]) });

    // Whoever leaves the Team keeps what is paid for already; then the computer stops, and their other hours stay untouched.
    await db.teamMembership.deleteMany({ where: { teamId: paying!.id, accountId: account.id } });
    await db.machine.update({ where: { id: (await row(id)).enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy' } });
    clock.ahead = 65 * 60_000;
    await look(id);
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
    expect(await offer()).toMatchObject({ sources: byTeam([full, { ...full, ...named(other!) }]) });
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, teamId: null, kind: 'adjustment' } })).toBe(0);
    expect(await press()).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
}, 90_000);

it('keeps a computer that a Team pays for whatever becomes of the person\'s own plan', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const team = await db.team.create({ data: { name: 'Paying', paidSeats: 2 } });
    const { account, press, signedIn, lease, offer, clock, look, row, web, errors } = await openHome([entry('first')], undefined, {}, { teamId: team.id });
    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin', planVoiceBillingBlocked: true } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
    expect(await offer()).toMatchObject({ sources: [{ team: { id: team.id }, availableMillicredits: 30_000 }] });

    const pressed = await press();
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
    const { id } = pressed.body.machine;
    await signedIn(id);
    await look(id);
    expect(await lease(id), errors()).toMatchObject({ status: 'running', teamId: team.id });

    // Without a plan of their own any more they leave the Team: the hour it paid for still counts, then the computer stops.
    await db.account.update({ where: { id: account.id }, data: { planVoiceBillingBlocked: false, planEndsAt: new Date(Date.now() - 1000) } });
    await db.teamMembership.deleteMany({ where: { accountId: account.id } });
    await look(id);
    expect(await lease(id), errors()).toMatchObject({ status: 'running' });
    await db.machine.update({ where: { id: (await row(id)).enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy' } });
    clock.ahead = 65 * 60_000;
    await look(id);
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
}, 90_000);

it('gives no hours of a Team whose payment failed, although its paid month still runs', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const team = await db.team.create({ data: { name: 'Unpaid', paidSeats: 2, planVoiceBillingBlocked: true, planEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60_000) } });
    const { account, press, offer, web } = await openHome([entry('first')], undefined, {}, { teamId: team.id });
    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
    expect(await offer()).toMatchObject({ sources: [{ availableMillicredits: 30_000 }] });
    expect(await press()).toMatchObject({ status: 409, body: { code: 'insufficient_credits' } });
    expect(web.state.created).toBe(0);
}, 60_000);

it('offers no computer while no provider can make one', async () => {
    const { offer } = await openHome([entry('first', { state: 'paused' })]);
    expect(await offer()).toEqual({ sizes: [], sources: [] });
}, 60_000);

it('charges nothing for a computer that never became usable, and still counts what it cost the operator', async () => {
    const { net, press, row, lease, offer, clock, look, power, account, errors } = await openHome([entry('first')], { who: 'everyone', standardHoursPerPersonPerMonth: 5 });
    net.before = (path, init) => {
        if (path === '/process.Process/Start' && /\bdaemon\b.*\bstart\b/s.test(new TextDecoder().decode(init?.body as Uint8Array))) throw new TypeError('fetch failed');
    };
    const { body: { machine: { id } } } = await press();
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'running' }); }, { timeout: 20_000 });
    clock.ahead = 20 * 60_000;
    await look(id);
    expect(await db.machine.findUniqueOrThrow({ where: { id: (await row(id)).enrolledMachineId! } })).toMatchObject({ active: false, daemonStateVersion: 0 });
    await power(id, 'stop');
    await vi.waitFor(async () => { expect(await lease(id), errors()).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    expect(await offer()).toMatchObject({ sources: [{ availableMillicredits: 5_000 }] });
    const entries = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id } });
    expect(entries.filter(({ kind }) => kind === 'adjustment')).toEqual([]);
    expect(entries.filter(({ kind, bucket }) => kind === 'provider_spend' && bucket === 'first').reduce((sum, { credits }) => sum + credits, 0)).toBeGreaterThan(150);
}, 90_000);

it.each(['a person\'s Start', 'an accepted message'] as const)('turns a computer off when the answer to %s got lost and the person stops it', async cause => {
    const { web, net, press, signedIn, lease, row, power, offer, clock, account, errors } = await openHome([entry('first')], { who: 'everyone', standardHoursPerPersonPerMonth: 5 });
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const machineId = (await row(id)).enrolledMachineId!;
    await power(id, 'stop');
    await vi.waitFor(async () => { expect(await lease(id)).toMatchObject({ status: 'hibernated' }); }, { timeout: 20_000 });
    await worker.settled();
    await db.machine.update({ where: { id: machineId }, data: { active: false } });
    const { deleteAt } = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle!;
    const left = await offer();

    clock.ahead = 60 * 60_000;
    // It goes on, and from then on the provider says nothing until the person has stopped it.
    let isSilent = false;
    net.answer = path => (isSilent ||= path.endsWith('/connect')) ? new Response(null, { status: 502 }) : undefined;
    if (cause === 'an accepted message') {
        await db.machine.update({ where: { id: machineId }, data: { operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } } } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: account.id, sessionId: session.id, machineId, data: 'fixture-session-key' })))
            .toMatchObject({ ok: true });
        expect(await enqueuePendingMessage({ actorUserId: account.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: machineId, requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Good morning' } } } })).toMatchObject({ ok: true });
    } else await power(id, 'start');
    await vi.waitFor(() => { expect(web.calls.filter(call => call.endsWith('/connect')).length, errors()).toBeGreaterThan(0); }, { timeout: 20_000 });
    await worker.settled();
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['running']);
    net.answer = undefined;
    await power(id, 'stop');
    await vi.waitFor(async () => {
        expect([...web.sandboxes.values()].map(({ state }) => state), errors()).toEqual(['paused']);
        expect(await lease(id)).toMatchObject({ status: 'hibernated' });
    }, { timeout: 20_000 });
    await worker.settled();
    expect(await row(id)).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
    expect(await offer()).toEqual(left);
    expect(readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle).toMatchObject({ state: 'stopped', deleteAt });
}, 90_000);

it('stops a computer for which nobody chose anything when it is unused, and keeps its files for 30 days', async () => {
    const { press, signedIn, row, lease, look, web, errors } = await openHome([entry('first')], undefined, {}, undefined, null);
    const { body: { machine: { id } } } = await press();
    await signedIn(id);
    const { enrolledMachineId, observation } = await row(id);
    const at = async (minutesAgo: number) => {
        const since = new Date(Date.now() - minutesAgo * 60_000);
        await db.managedMachine.update({ where: { id }, data: { createdAt: since, observation: { ...observation as object, observedAt: since.getTime() } } });
        await db.machine.update({ where: { id: enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(),
            managedActivityKind: 'idle', managedActivityIdleSince: since } });
        await look(id);
    };
    await at(50);
    expect((await lease(id)).status, errors()).toBe('running');
    await at(70);
    expect(await lease(id), errors()).toMatchObject({ status: 'hibernated' });
    expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
    const { stoppedAt, deleteAt } = readManagedAdmissionState((await row(id)).admittedInput).hostedLifecycle!;
    expect(deleteAt! - stoppedAt!).toBe(30 * 24 * 60 * 60_000);
}, 60_000);

it('counts what is left of the month and what was bought on top', async () => {
    process.env.HAPPIER_PLANS__CONFIG = 'cloud';
    const { account, offer } = await openHome([entry('first')]);
    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'admin' } });
    await inTx(async tx => {
        await recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id, kind: 'adjustment', bucket: 'included', credits: -20_000 });
        await recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id, kind: 'purchased', credits: 10_000 });
    });
    expect(await offer()).toMatchObject({ sources: [{ includedMillicredits: 30_000, availableMillicredits: 20_000, purchasedMillicredits: 10_000 }] });
    expect((await getPlanQuotaSnapshot({ accountId: account.id, env: process.env }))?.live).toMatchObject({ sandboxAvailableMillicredits: 20_000 });
}, 60_000);
