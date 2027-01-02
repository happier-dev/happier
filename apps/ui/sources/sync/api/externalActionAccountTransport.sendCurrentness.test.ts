import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1,
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV2Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
    projectExternalActionHttpError,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
    openExternalActionRequestV2,
    prepareExternalActionResponseV2,
    type ExternalActionEncryptionBindingV2,
} from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import { computeMachineInstallationKeyFingerprintsV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import {
    ExternalActionRequesterInvocationV1Schema,
    openExternalActionInvocationTransportKeyV1,
    openExternalActionRequesterAccountContextV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import {
    installationKeyPairFixture,
    installationRecipientAnswerFixture,
    installationXWingFixture,
} from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
    createHydratedPlainMachineFixture,
    createMachineFixture,
    createMachineReadBatchResponseFixture,
    createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storageStore';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    createSocketAccountEncryptionObservation,
    readSettledAccountEncryptionIdentity,
} from '@/sync/api/account/apiAccountEncryptionMode';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { executeOriginalAccountMachineAction } = await import('./externalActionAccountTransport');

const HOME_ID = 'srv_send_currentness_test';
const ACCOUNT_ID = 'owner';
const MACHINE_ID = 'machine-own-1';
const INSTALLATION_ID = 'inst-own-1';
const SESSION_ID = 'sess-1';
const MINT_PATH = bindExternalActionExecutionAuthorizationHttpPathV1(SESSION_MESSAGE_SEND_ACTION_ID_V1);
const EXEC_PATH = `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}`;

function makeInvocation(_requestId: string) {
    return ExternalActionRequesterInvocationV1Schema.parse({
        authority: 'present_user',
        surface: 'ui',
        caller: { kind: 'host' },
    });
}

function makeOwnMachineRow(params: Readonly<{
    accountId: string;
    resourceMode: 'plain' | 'e2ee';
    recipient: ReturnType<typeof installationRecipientAnswerFixture>;
    installationKeySelfBindingV1?: string;
    metadata?: string;
}>) {
    return {
        ...createPlainMachineRowFixture({ id: MACHINE_ID, accountId: params.accountId }),
        ...params.recipient,
        accessClass: 'full' as const,
        ...(params.metadata !== undefined ? { metadata: params.metadata } : {}),
        ...(params.installationKeySelfBindingV1 !== undefined
            ? { installationKeySelfBindingV1: params.installationKeySelfBindingV1 }
            : {}),
        access: {
            custodian: { accountId: params.accountId, displayName: 'Owner' },
            role: 'manage' as const,
            resourceMode: params.resourceMode,
            accessState: 'ready' as const,
        },
    };
}

function makeSelfBinding(params: Readonly<{
    contentRoot: Uint8Array;
    accountId?: string;
    machineId?: string;
    installationId?: string;
    recipient: ReturnType<typeof installationRecipientAnswerFixture>;
}>): string {
    return sealMachineInstallationKeySelfBindingV1({
        contentRoot: params.contentRoot,
        randomBytes: getRandomBytes,
        target: {
            homeId: HOME_ID,
            accountId: params.accountId ?? ACCOUNT_ID,
            machineId: params.machineId ?? MACHINE_ID,
            installationId: params.installationId ?? INSTALLATION_ID,
            installationMlDsa65PublicKey: decodeBase64(params.recipient.installationMlDsa65PublicKey, 'base64url'),
            installationXWingPublicKey: decodeBase64(params.recipient.installationXWingPublicKey, 'base64url'),
        },
    });
}

async function setupSettledAccount(params: Readonly<{
    mode: 'plain' | 'e2ee';
    credentials: AuthCredentials;
    settledWitness: AccountEncryptionCurrentnessResponse;
    liveWitness?: AccountEncryptionCurrentnessResponse;
    connected?: boolean;
    skipInitialRead?: boolean;
}>) {
    const serverUrl = `https://send-currentness-${Math.random().toString(36).slice(2)}.test`;
    const serverId = await homes.addHome({
        name: 'Send Currentness Home',
        serverUrl,
        serverIdentityId: HOME_ID,
        accountId: ACCOUNT_ID,
        currentAccount: true,
        accountEncryptionMode: params.mode,
        credentials: params.credentials,
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: params.settledWitness,
    });
    const bootstrapAccount = await captureLazyActionAccountContext(serverId);
    const obs = createSocketAccountEncryptionObservation({
        credentials: params.credentials,
        serverId,
        endpointUrl: serverUrl,
        runtimeOrigin: serverUrl,
        homeCarrierEndpointId: null,
        request: bootstrapAccount.request,
        isCurrent: () => bootstrapAccount.accountLifetime.isCurrent(),
    });
    if (params.connected !== false) {
        obs.connected();
        if (!params.skipInitialRead) {
            await obs.binding.read();
        }
    }
    if (params.liveWitness) {
        homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: params.liveWitness,
        });
    }
    vi.spyOn(sync, 'getAccountEncryptionObservationBinding').mockImplementation((_creds, reqServerId) =>
        (!reqServerId || reqServerId === serverId || reqServerId === HOME_ID) ? obs.binding : null,
    );
    const account = await captureLazyActionAccountContext(serverId);
    const origDispose = obs.dispose.bind(obs);
    return {
        serverId,
        account,
        obs: {
            ...obs,
            dispose() {
                origDispose();
                bootstrapAccount.dispose();
            },
        },
    };
}

function seedSettledOwnMachineInStore(params: Readonly<{
    serverId: string;
    account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    accountId: string;
    resourceMode: 'plain' | 'e2ee';
    recipient: ReturnType<typeof installationRecipientAnswerFixture>;
    metadata?: Record<string, unknown>;
}>) {
    const machine = createMachineFixture({
        id: MACHINE_ID,
        createdAt: 1,
        updatedAt: 100,
        active: true,
        activeAt: Date.now(),
        revokedAt: null,
        replacedByMachineId: null,
        kind: 'persistent',
        installationId: INSTALLATION_ID,
        installationMlDsa65PublicKey: params.recipient.installationMlDsa65PublicKey,
        accessClass: 'full',
        availability: { kind: 'available' },
        metadataVersion: 1,
        daemonStateVersion: 1,
        metadata: (params.metadata ?? {
            host: 'own-host',
            platform: 'linux',
            happyCliVersion: '0.3.0',
            happyHomeDir: '/tmp/.happier',
            homeDir: '/tmp',
        }) as never,
        access: {
            custodian: { accountId: params.accountId, displayName: 'Owner' },
            role: 'manage',
            resourceMode: params.resourceMode,
            accessState: 'ready',
        },
    });
    publishMachineActivity(machine, { active: true, activeAt: machine.activeAt }, []);
    storage.setState({
        isDataReady: true,
        profileScope: params.account.accountLifetime.scope,
        machineListStatusByServerId: { [params.serverId]: 'idle' },
    });
    storage.getState().applyMachines([machine], true, {
        sourceServerId: params.serverId,
        sourceAccountId: params.accountId,
    });
}

function mintBindingForEnvelope(params: Readonly<{
    envelope: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope'];
    machineId: string;
    custodianAccountId: string;
    admittedMachineRole: 'manage' | 'use';
    accountEncryptionMode: 'plain' | 'e2ee';
}>) {
    const { envelope } = params;
    return {
        serverIdentityId: HOME_ID,
        accountId: ACCOUNT_ID,
        authentication: { kind: 'account' as const, tokenEpoch: 0 },
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        requestId: envelope.requestId!,
        target: { kind: 'session' as const, sessionId: SESSION_ID },
        machineId: params.machineId,
        installationId: INSTALLATION_ID,
        admittedMachineRole: params.admittedMachineRole,
        accountEncryptionMode: params.accountEncryptionMode,
        custodianAccountId: params.custodianAccountId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(envelope.idempotencyKey ? { idempotencyKey: envelope.idempotencyKey } : {}),
        ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
    };
}

function makeAccountBinding(accountId: string, requestId: string): ExternalActionEncryptionBindingV2 {
    return {
        serverIdentityId: HOME_ID,
        accountId,
        authentication: { kind: 'account', tokenEpoch: 0 },
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        requestId,
        target: { kind: 'session', sessionId: SESSION_ID },
    };
}

describe('session.message.send settled encryption currentness and own installation binding', () => {
    beforeEach(async () => {
        await homes.reset();
        storage.setState({ machines: {}, machineListByServerId: {}, profileScope: null });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await homes.reset();
    });

    it('happy path (settled E2EE): sends with 0 /v1/account/encryption/currentness and 0 /v1/machines/read-batch calls when execution-authorization carries installationKeySelfBindingV1', async () => {
        const secret = new Uint8Array(32).fill(51);
        const contentRoot = deriveAccountContentRootV2(secret);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-e2ee-ok' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const witness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({ mode: 'e2ee', credentials, settledWitness: witness });
        try {
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(61));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const selfBinding = makeSelfBinding({ contentRoot, recipient });
            seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'e2ee', recipient });

            let observedMintAccept: string | null = null;
            homes.answer(serverId, MINT_PATH, {
                select: (body, req) => {
                    observedMintAccept = new Headers(req.init?.headers).get('accept');
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-e2ee-happy',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: MACHINE_ID,
                                custodianAccountId: ACCOUNT_ID,
                                admittedMachineRole: 'manage',
                                accountEncryptionMode: 'e2ee',
                            }),
                            installationRecipient: {
                                ...recipient,
                                accessClass: 'full',
                                installationKeySelfBindingV1: selfBinding,
                            },
                        }),
                    };
                },
            });
            homes.answer(serverId, EXEC_PATH, {
                select: body => {
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                    const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                    const opened = openExternalActionRequestV2({
                        envelope: env,
                        binding: bind,
                        material: { type: 'contentRoot', contentRoot },
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    });
                    expect(opened?.input).toMatchObject({ localId: 'msg-happy-1', message: 'hello' });
                    const reqCtx = openExternalActionRequesterAccountContextV1({
                        authorization: parsed.executionAuthorization!,
                        machineId: MACHINE_ID,
                        installationId: INSTALLATION_ID,
                        serverIdentityId: HOME_ID,
                        installationXWing: installationXWingFixture(keyPair.secretKey),
                        purpose: { kind: 'external_action' },
                        includeInvocation: true,
                    });
                    expect(reqCtx?.credentials.token).toBe(token);
                    return {
                        body: prepareExternalActionResponseV2({
                            binding: bind,
                            executedMachineId: MACHINE_ID,
                            material: { type: 'contentRoot', contentRoot },
                            request: env,
                            execution: { ok: true, result: { status: 'accepted', localId: 'msg-happy-1' } },
                            randomBytes: getRandomBytes,
                        }).response,
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-happy-1',
                machineId: MACHINE_ID,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-happy-1', message: 'hello' },
                invocation: makeInvocation('req-happy-1'),
            });
            expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-happy-1' } });
            const paths = homes.requests.slice(before).map(r => `${r.method} ${r.path}`);
            expect(paths).toEqual([`POST ${MINT_PATH}`, `POST ${EXEC_PATH}`]);
            expect(observedMintAccept).toBe(EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it.each(['top', 'recipient', 'binding', 'self binding', 'missing', 'wrong', 'unknown value', 'upgrade'] as const)(
        'settled Send with a %s execution-authorization answer',
        async scenario => {
            const secret = new Uint8Array(32).fill(51);
            const contentRoot = deriveAccountContentRootV2(secret);
            const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-e2ee-ok' });
            const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
            const witness: AccountEncryptionCurrentnessResponse = {
                ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
                accountScopedWriteV2At: 100,
                pqEnrollmentAvailable: true,
            };
            const { serverId, account, obs } = await setupSettledAccount({ mode: 'e2ee', credentials, settledWitness: witness });
            try {
                const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(61));
                const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
                const selfBinding = makeSelfBinding({ contentRoot, recipient });
                seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'e2ee', recipient });

                homes.answer(serverId, MINT_PATH, {
                    select: body => {
                        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                        const answer = ExternalActionExecutionAuthorizationV1Schema.parse({
                                v: 1,
                                token: 'auth-e2ee-happy',
                                binding: mintBindingForEnvelope({
                                    envelope,
                                    machineId: MACHINE_ID,
                                    custodianAccountId: ACCOUNT_ID,
                                    admittedMachineRole: 'manage',
                                    accountEncryptionMode: 'e2ee',
                                }),
                                installationRecipient: {
                                    ...recipient,
                                    accessClass: 'full',
                                    installationKeySelfBindingV1: selfBinding,
                                },
                            });
                        if (scenario === 'upgrade') return { status: 426, body: { error: 'client-upgrade-required',
                            requirement: { v: 1, kind: 'account-stored-content', minimumProtocolVersion: 5 } } };
                        if (scenario === 'top') return { body: { ...answer, futureField: true } };
                        if (scenario === 'recipient') return { body: { ...answer,
                            installationRecipient: { ...answer.installationRecipient, futureField: true } } };
                        if (scenario === 'binding') return { body: { ...answer, binding: { ...answer.binding, futureField: true } } };
                        if (scenario === 'self binding') return { body: { ...answer, installationRecipient: { ...answer.installationRecipient,
                            installationKeySelfBindingV1: { envelope: selfBinding, futureField: true } } } };
                        if (scenario === 'missing') return { body: { ...answer, token: undefined } };
                        if (scenario === 'wrong') return { body: { ...answer, installationRecipient: { ...answer.installationRecipient, installationId: 7 } } };
                        if (scenario === 'unknown value') return { body: { ...answer, installationRecipient: { ...answer.installationRecipient, accessClass: 'future' } } };
                        return { body: answer };
                    },
                });
                homes.answer(serverId, EXEC_PATH, {
                    select: body => {
                        const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                        expect(parsed.executionAuthorization?.installationRecipient).toBeUndefined();
                        expect(parsed.executionAuthorization?.binding).toEqual(mintBindingForEnvelope({
                            envelope: parsed.envelope, machineId: MACHINE_ID, custodianAccountId: ACCOUNT_ID,
                            admittedMachineRole: 'manage', accountEncryptionMode: 'e2ee',
                        }));
                        const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                        const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                        const opened = openExternalActionRequestV2({
                            envelope: env,
                            binding: bind,
                            material: { type: 'contentRoot', contentRoot },
                            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                        });
                        expect(opened?.input).toMatchObject({ localId: 'msg-happy-1', message: 'hello' });
                        const reqCtx = openExternalActionRequesterAccountContextV1({
                            authorization: parsed.executionAuthorization!,
                            machineId: MACHINE_ID,
                            installationId: INSTALLATION_ID,
                            serverIdentityId: HOME_ID,
                            installationXWing: installationXWingFixture(keyPair.secretKey),
                            purpose: { kind: 'external_action' },
                            includeInvocation: true,
                        });
                        expect(reqCtx?.credentials.token).toBe(token);
                        return {
                            body: prepareExternalActionResponseV2({
                                binding: bind,
                                executedMachineId: MACHINE_ID,
                                material: { type: 'contentRoot', contentRoot },
                                request: env,
                                execution: { ok: true, result: { status: 'accepted', localId: 'msg-happy-1' } },
                                randomBytes: getRandomBytes,
                            }).response,
                        };
                    },
                });

                const before = homes.requests.length;
                const res = await executeOriginalAccountMachineAction({
                    account,
                    actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                    requestId: 'req-happy-1',
                    machineId: MACHINE_ID,
                    sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                    input: { sessionId: SESSION_ID, localId: 'msg-happy-1', message: 'hello' },
                    invocation: makeInvocation('req-happy-1'),
                });
                if (scenario !== 'top' && scenario !== 'recipient') {
                    expect(res).toMatchObject(scenario === 'upgrade'
                        ? { ok: false, effectAttempted: false, failureCause: { errorCode: 'client-upgrade-required', httpStatus: 426 } }
                        : { ok: false, errorCode: 'admission_unavailable' });
                    if (scenario === 'upgrade') {
                        expect(resolveActionExecutionErrorMessage(res, 'fallback')).toBe(t('welcome.homeIncompatibleReason'));
                    }
                    expect(homes.requests.slice(before).map(r => r.path)).toEqual([MINT_PATH]);
                    return;
                }
                expect(res).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-happy-1' } });
                const paths = homes.requests.slice(before).map(r => `${r.method} ${r.path}`);
                expect(paths).toEqual([`POST ${MINT_PATH}`, `POST ${EXEC_PATH}`]);
            } finally {
                obs.dispose();
                account.dispose();
            }
        },
    );

    it('1. encryption turned on elsewhere just before Send: plain refused, one retry reading live, sent once encrypted with same message id', async () => {
        const secret = new Uint8Array(32).fill(52);
        const contentRoot = deriveAccountContentRootV2(secret);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-plain-to-e2ee' });
        // Historical custody lets plain settled observation pass downgrade check while still holding keys for E2EE re-enable.
        const credentials: AuthCredentials = {
            token,
            secret: encodeBase64(secret, 'base64url'),
            custody: 'historical',
            encryptionOffAtMs: 50,
        };
        const plainWitness: AccountEncryptionCurrentnessResponse = {
            mode: 'plain',
            updatedAt: 50,
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
        };
        const liveE2eeWitness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials({ token, secret: encodeBase64(secret, 'base64url') }),
            mode: 'e2ee',
            updatedAt: 200,
            accountScopedWriteV2At: 200,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({
            mode: 'plain',
            credentials,
            settledWitness: plainWitness,
            liveWitness: liveE2eeWitness,
        });
        try {
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(62));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const selfBinding = makeSelfBinding({ contentRoot, recipient });
            seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'plain', recipient });

            const freshRow = makeOwnMachineRow({
                accountId: ACCOUNT_ID,
                resourceMode: 'e2ee',
                recipient,
                installationKeySelfBindingV1: selfBinding,
            });
            homes.answer(serverId, 'POST /v1/machines/read-batch', {
                select: async body => ({
                    body: await createMachineReadBatchResponseFixture(body, id => (id === MACHINE_ID ? freshRow : null)).json(),
                }),
            });

            let mintCalls = 0;
            homes.answer(serverId, MINT_PATH, {
                select: body => {
                    mintCalls += 1;
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    if (envelope.v === 1) {
                        // Home is already E2EE: refuses plain v1 envelope before any effect.
                        const httpErr = projectExternalActionHttpError('invalid_envelope', envelope.requestId);
                        return { status: httpErr.statusCode, body: httpErr.payload };
                    }
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-after-e2ee-on',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: MACHINE_ID,
                                custodianAccountId: ACCOUNT_ID,
                                admittedMachineRole: 'manage',
                                accountEncryptionMode: 'e2ee',
                            }),
                            installationRecipient: {
                                ...recipient,
                                accessClass: 'full',
                                installationKeySelfBindingV1: selfBinding,
                            },
                        }),
                    };
                },
            });

            const receivedEnvelopes: unknown[] = [];
            homes.answer(serverId, EXEC_PATH, {
                select: body => {
                    receivedEnvelopes.push(body);
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                    const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                    const opened = openExternalActionRequestV2({
                        envelope: env,
                        binding: bind,
                        material: { type: 'contentRoot', contentRoot },
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    });
                    expect(opened?.input).toMatchObject({ localId: 'msg-upgrade-1', message: 'upgraded text' });
                    return {
                        body: prepareExternalActionResponseV2({
                            binding: bind,
                            executedMachineId: MACHINE_ID,
                            material: { type: 'contentRoot', contentRoot },
                            request: env,
                            execution: { ok: true, result: { status: 'accepted', localId: 'msg-upgrade-1' } },
                            randomBytes: getRandomBytes,
                        }).response,
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-upgrade-1',
                machineId: MACHINE_ID,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-upgrade-1', message: 'upgraded text' },
                invocation: makeInvocation('req-upgrade-1'),
            });

            expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-upgrade-1' } });
            expect(mintCalls).toBe(2);
            expect(receivedEnvelopes).toHaveLength(1);
            const currentnessCalls = homes.requests.slice(before).filter(r => r.path === '/v1/account/encryption/currentness');
            expect(currentnessCalls).toHaveLength(1);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('2. pinned E2EE device with Home reporting plain: refused with downgrade pin error and no plain body sent', async () => {
        const secret = new Uint8Array(32).fill(53);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-pinned' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const plainWitness: AccountEncryptionCurrentnessResponse = {
            mode: 'plain',
            updatedAt: 100,
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
        };
        const { serverId, account, obs } = await setupSettledAccount({
            mode: 'e2ee',
            credentials,
            settledWitness: plainWitness,
            liveWitness: plainWitness,
            skipInitialRead: true,
        });
        try {
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(63));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'plain', recipient });

            // Also verify direct settled-read helper enforces downgrade pin even if a binding reports plain.
            const fakePlainBinding = {
                ...obs.binding,
                peek: () => ({
                    mode: 'plain' as const,
                    version: 1,
                    updatedAt: 100,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    accountScopedWriteV2At: null,
                }),
            };
            vi.spyOn(sync, 'getAccountEncryptionObservationBinding').mockReturnValue(fakePlainBinding);
            expect(() => readSettledAccountEncryptionIdentity(credentials)).toThrowError(
                expect.objectContaining({ code: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED }),
            );
            vi.spyOn(sync, 'getAccountEncryptionObservationBinding').mockImplementation((_creds, reqServerId) =>
                (!reqServerId || reqServerId === serverId || reqServerId === HOME_ID) ? obs.binding : null,
            );

            const before = homes.requests.length;
            await expect(
                executeOriginalAccountMachineAction({
                    account,
                    actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                    requestId: 'req-pinned-1',
                    machineId: MACHINE_ID,
                    sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                    input: { sessionId: SESSION_ID, localId: 'msg-pinned-1', message: 'secret text never plain' },
                    invocation: makeInvocation('req-pinned-1'),
                }),
            ).rejects.toMatchObject({ code: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED });

            const sent = homes.requests.slice(before).filter(r => r.path === MINT_PATH || r.path === EXEC_PATH);
            expect(sent).toHaveLength(0);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('3. write rule (accountScopedWriteV2At) changed in between: one retry reading live, re-sealed under current rule, same message id', async () => {
        const secret = new Uint8Array(32).fill(54);
        const contentRoot = deriveAccountContentRootV2(secret);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-write-rule' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const oldRuleWitness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: null,
            pqEnrollmentAvailable: true,
        };
        const newRuleWitness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 500,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({
            mode: 'e2ee',
            credentials,
            settledWitness: oldRuleWitness,
            liveWitness: newRuleWitness,
        });
        try {
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(64));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const selfBinding = makeSelfBinding({ contentRoot, recipient });
            seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'e2ee', recipient });
            const row = makeOwnMachineRow({
                accountId: ACCOUNT_ID,
                resourceMode: 'e2ee',
                recipient,
                installationKeySelfBindingV1: selfBinding,
            });
            homes.answer(serverId, 'POST /v1/machines/read-batch', {
                select: async body => ({
                    body: await createMachineReadBatchResponseFixture(body, id => (id === MACHINE_ID ? row : null)).json(),
                }),
            });

            homes.answer(serverId, MINT_PATH, {
                select: body => {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-write-rule',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: MACHINE_ID,
                                custodianAccountId: ACCOUNT_ID,
                                admittedMachineRole: 'manage',
                                accountEncryptionMode: 'e2ee',
                            }),
                            installationRecipient: {
                                ...recipient,
                                accessClass: 'full',
                                installationKeySelfBindingV1: selfBinding,
                            },
                        }),
                    };
                },
            });

            const seenRequestIds: string[] = [];
            let execCalls = 0;
            homes.answer(serverId, EXEC_PATH, {
                select: body => {
                    execCalls += 1;
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                    seenRequestIds.push(env.requestId!);
                    if (execCalls === 1) {
                        // First send used legacy write policy; Home refuses pre-effect.
                        const httpErr = projectExternalActionHttpError('invalid_encrypted_envelope', env.requestId);
                        return { status: httpErr.statusCode, body: httpErr.payload };
                    }
                    const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                    const opened = openExternalActionRequestV2({
                        envelope: env,
                        binding: bind,
                        material: { type: 'contentRoot', contentRoot },
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    });
                    expect(opened?.input).toMatchObject({ localId: 'msg-rule-1', message: 'same message id' });
                    return {
                        body: prepareExternalActionResponseV2({
                            binding: bind,
                            executedMachineId: MACHINE_ID,
                            material: { type: 'contentRoot', contentRoot },
                            request: env,
                            execution: { ok: true, result: { status: 'accepted', localId: 'msg-rule-1' } },
                            randomBytes: getRandomBytes,
                        }).response,
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-rule-1',
                machineId: MACHINE_ID,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-rule-1', message: 'same message id' },
                invocation: makeInvocation('req-rule-1'),
            });

            expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-rule-1' } });
            expect(execCalls).toBe(2);
            expect(seenRequestIds).toEqual(['req-rule-1', 'req-rule-1']);
            const currentnessCalls = homes.requests.slice(before).filter(r => r.path === '/v1/account/encryption/currentness');
            expect(currentnessCalls).toHaveLength(1);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('4. connection down then up (unsettled reconnect): performs live /v1/account/encryption/currentness read', async () => {
        const secret = new Uint8Array(32).fill(55);
        const contentRoot = deriveAccountContentRootV2(secret);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-reconnect' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const witness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({ mode: 'e2ee', credentials, settledWitness: witness });
        try {
            // Simulate disconnect then reconnect BEFORE observation settles again.
            obs.disconnected();
            obs.connected();

            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(65));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const selfBinding = makeSelfBinding({ contentRoot, recipient });
            seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'e2ee', recipient });

            homes.answer(serverId, MINT_PATH, {
                select: body => {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-reconnect',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: MACHINE_ID,
                                custodianAccountId: ACCOUNT_ID,
                                admittedMachineRole: 'manage',
                                accountEncryptionMode: 'e2ee',
                            }),
                            installationRecipient: {
                                ...recipient,
                                accessClass: 'full',
                                installationKeySelfBindingV1: selfBinding,
                            },
                        }),
                    };
                },
            });
            homes.answer(serverId, EXEC_PATH, {
                select: body => {
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                    const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                    return {
                        body: prepareExternalActionResponseV2({
                            binding: bind,
                            executedMachineId: MACHINE_ID,
                            material: { type: 'contentRoot', contentRoot },
                            request: env,
                            execution: { ok: true, result: { status: 'accepted', localId: 'msg-reconn-1' } },
                            randomBytes: getRandomBytes,
                        }).response,
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-reconn-1',
                machineId: MACHINE_ID,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-reconn-1', message: 'after reconnect' },
                invocation: makeInvocation('req-reconn-1'),
            });
            expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-reconn-1' } });
            const currentnessCalls = homes.requests.slice(before).filter(r => r.path === '/v1/account/encryption/currentness');
            expect(currentnessCalls.length).toBeGreaterThanOrEqual(1);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('5. computer without binding with settled pqEnrollmentAvailable=false and live=true: reads live before fallback and never opens older pin', async () => {
        const secret = new Uint8Array(32).fill(56);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-pq-rule4' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const settledWitness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
        };
        const liveWitness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({
            mode: 'e2ee',
            credentials,
            settledWitness,
            liveWitness,
        });
        try {
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(66));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const fingerprints = computeMachineInstallationKeyFingerprintsV1({
                installationMlDsa65PublicKey: decodeBase64(recipient.installationMlDsa65PublicKey, 'base64url'),
                installationXWingPublicKey: decodeBase64(recipient.installationXWingPublicKey, 'base64url'),
            });
            // Seed older pin in machine metadata so if rule 4 were violated, Send would wrongly accept the older pin!
            seedSettledOwnMachineInStore({
                serverId,
                account,
                accountId: ACCOUNT_ID,
                resourceMode: 'e2ee',
                recipient,
                metadata: {
                    installationKeyFingerprint: fingerprints.installationKeyFingerprint,
                    installationXWingKeyFingerprint: fingerprints.installationXWingKeyFingerprint,
                },
            });
            // Machine row has NO installationKeySelfBindingV1!
            const unboundRow = makeOwnMachineRow({
                accountId: ACCOUNT_ID,
                resourceMode: 'e2ee',
                recipient,
            });
            homes.answer(serverId, 'POST /v1/machines/read-batch', {
                select: async body => ({
                    body: await createMachineReadBatchResponseFixture(body, id => (id === MACHINE_ID ? unboundRow : null)).json(),
                }),
            });
            homes.answer(serverId, MINT_PATH, {
                select: body => {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-unbound',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: MACHINE_ID,
                                custodianAccountId: ACCOUNT_ID,
                                admittedMachineRole: 'manage',
                                accountEncryptionMode: 'e2ee',
                            }),
                            // No installationKeySelfBindingV1 in authorization answer either.
                            installationRecipient: { ...recipient, accessClass: 'full' },
                        }),
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-pq-1',
                machineId: MACHINE_ID,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-pq-1', message: 'must refuse older pin' },
                invocation: makeInvocation('req-pq-1'),
            });

            expect(res.ok).toBe(false);
            expect(!res.ok && res.errorCode).toBe('installation_key_unbound');
            const paths = homes.requests.slice(before).map(r => `${r.method} ${r.path}`);
            expect(paths).toContain('GET /v1/account/encryption/currentness');
            expect(paths).not.toContain(`POST ${EXEC_PATH}`);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('6. wrong installationKeySelfBindingV1 in execution-authorization answer: refused, no sign-in sent', async () => {
        const secret = new Uint8Array(32).fill(57);
        const contentRoot = deriveAccountContentRootV2(secret);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-wrong-binding' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const witness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({ mode: 'e2ee', credentials, settledWitness: witness });
        try {
            const genuineKeys = installationKeyPairFixture(new Uint8Array(32).fill(67));
            const attackerKeys = installationKeyPairFixture(new Uint8Array(32).fill(99));
            const genuineRecipient = installationRecipientAnswerFixture(genuineKeys, INSTALLATION_ID);
            const attackerRecipient = installationRecipientAnswerFixture(attackerKeys, INSTALLATION_ID);
            const wrongSelfBinding = makeSelfBinding({ contentRoot, recipient: genuineRecipient });
            seedSettledOwnMachineInStore({ serverId, account, accountId: ACCOUNT_ID, resourceMode: 'e2ee', recipient: genuineRecipient });

            // Even if read-batch returns the genuine machine row, the substituted recipient in authorization must be refused.
            const genuineRow = makeOwnMachineRow({
                accountId: ACCOUNT_ID,
                resourceMode: 'e2ee',
                recipient: genuineRecipient,
                installationKeySelfBindingV1: wrongSelfBinding,
            });
            homes.answer(serverId, 'POST /v1/machines/read-batch', {
                select: async body => ({
                    body: await createMachineReadBatchResponseFixture(body, id => (id === MACHINE_ID ? genuineRow : null)).json(),
                }),
            });
            homes.answer(serverId, MINT_PATH, {
                select: body => {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-wrong-binding',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: MACHINE_ID,
                                custodianAccountId: ACCOUNT_ID,
                                admittedMachineRole: 'manage',
                                accountEncryptionMode: 'e2ee',
                            }),
                            // Substituted keys with genuine self-binding (mismatch!).
                            installationRecipient: {
                                ...attackerRecipient,
                                accessClass: 'full',
                                installationKeySelfBindingV1: wrongSelfBinding,
                            },
                        }),
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-wrong-bind-1',
                machineId: MACHINE_ID,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-wrong-bind-1', message: 'never send to attacker' },
                invocation: makeInvocation('req-wrong-bind-1'),
            });

            expect(res.ok).toBe(false);
            expect(!res.ok && (res.errorCode === 'installation_key_mismatch' || res.errorCode === 'installation_key_unbound')).toBe(true);
            const execCalls = homes.requests.slice(before).filter(r => r.path === EXEC_PATH);
            expect(execCalls).toHaveLength(0);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('7. guest Send unchanged: reads live /v1/account/encryption/currentness and uses guest sign-in path', async () => {
        const secret = new Uint8Array(32).fill(58);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-guest' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const witness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({ mode: 'e2ee', credentials, settledWitness: witness });
        try {
            const custodianId = 'other-owner-account';
            const guestMachineId = 'machine-foreign-1';
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(68));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const fingerprints = computeMachineInstallationKeyFingerprintsV1({
                installationMlDsa65PublicKey: decodeBase64(recipient.installationMlDsa65PublicKey, 'base64url'),
                installationXWingPublicKey: decodeBase64(recipient.installationXWingPublicKey, 'base64url'),
            });
            const foreignMachine = createHydratedPlainMachineFixture({
                id: guestMachineId,
                accountId: custodianId,
                machine: {
                    active: true,
                    revokedAt: null,
                    replacedByMachineId: null,
                    kind: 'persistent',
                    installationId: INSTALLATION_ID,
                    installationMlDsa65PublicKey: recipient.installationMlDsa65PublicKey,
                    accessClass: 'full',
                    access: {
                        custodian: { accountId: custodianId, displayName: 'Host' },
                        role: 'use',
                        resourceMode: 'e2ee',
                        accessState: 'ready',
                    },
                    metadata: {
                        host: 'guest-host',
                        platform: 'linux',
                        happyCliVersion: '0.3.0',
                        happyHomeDir: '/tmp/happier',
                        homeDir: '/tmp',
                        installationKeyFingerprint: fingerprints.installationKeyFingerprint,
                        installationXWingKeyFingerprint: fingerprints.installationXWingKeyFingerprint,
                    } as never,
                },
            });
            storage.setState({
                profileScope: { serverId, accountId: ACCOUNT_ID },
                machineListStatusByServerId: { [serverId]: 'idle' },
            });
            storage.getState().applyMachines([foreignMachine], true, { sourceServerId: serverId, sourceAccountId: ACCOUNT_ID });
            const foreignRow = {
                ...createPlainMachineRowFixture({ id: guestMachineId, accountId: custodianId }),
                ...recipient,
                accessClass: 'full' as const,
                access: {
                    custodian: { accountId: custodianId, displayName: 'Host' },
                    role: 'use' as const,
                    resourceMode: 'e2ee' as const,
                    accessState: 'ready' as const,
                },
            };
            homes.answer(serverId, 'POST /v1/machines/read-batch', {
                select: async body => ({
                    body: await createMachineReadBatchResponseFixture(body, id => (id === guestMachineId ? foreignRow : null)).json(),
                }),
            });
            homes.answer(serverId, 'POST /v1/account/sign-ins/other-computer', {
                body: { token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'other-comp-sign-in' }) },
            });
            let observedGuestMintAccept: string | null = null;
            homes.answer(serverId, MINT_PATH, {
                select: (body, req) => {
                    observedGuestMintAccept = new Headers(req.init?.headers).get('accept');
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-guest',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: guestMachineId,
                                custodianAccountId: custodianId,
                                admittedMachineRole: 'use',
                                accountEncryptionMode: 'e2ee',
                            }),
                            installationRecipient: { ...recipient, accessClass: 'full' },
                        }),
                    };
                },
            });
            homes.answer(serverId, EXEC_PATH, {
                select: body => {
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                    const reqCtx = openExternalActionRequesterAccountContextV1({
                        authorization: parsed.executionAuthorization!,
                        machineId: guestMachineId,
                        installationId: INSTALLATION_ID,
                        serverIdentityId: HOME_ID,
                        installationXWing: installationXWingFixture(keyPair.secretKey),
                        purpose: { kind: 'external_action' },
                        includeInvocation: true,
                    });
                    expect(reqCtx?.credentials.token).not.toBe(token);
                    const openedTransport = openExternalActionInvocationTransportKeyV1({
                        authorization: parsed.executionAuthorization!,
                        machineId: guestMachineId,
                        installationId: INSTALLATION_ID,
                        serverIdentityId: HOME_ID,
                        installationXWing: installationXWingFixture(keyPair.secretKey),
                    });
                    expect(openedTransport).toBeDefined();
                    const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                    return {
                        body: prepareExternalActionResponseV2({
                            binding: bind,
                            executedMachineId: guestMachineId,
                            material: openedTransport!,
                            request: env,
                            execution: { ok: true, result: { status: 'accepted', localId: 'msg-guest-1' } },
                            randomBytes: getRandomBytes,
                        }).response,
                    };
                },
            });

            const before = homes.requests.length;
            const res = await executeOriginalAccountMachineAction({
                account,
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                requestId: 'req-guest-1',
                machineId: guestMachineId,
                sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                input: { sessionId: SESSION_ID, localId: 'msg-guest-1', message: 'guest hello' },
                invocation: makeInvocation('req-guest-1'),
            });

            expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-guest-1' } });
            const paths = homes.requests.slice(before).map(r => `${r.method} ${r.path}`);
            expect(paths).toContain('GET /v1/account/encryption/currentness');
            expect(paths).toContain('POST /v1/account/sign-ins/other-computer');
            expect(observedGuestMintAccept).not.toBe(EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1);
        } finally {
            obs.dispose();
            account.dispose();
        }
    });

    it('8. guest Send with settled own Account starts live /v1/account/encryption/currentness in parallel with /v1/machines/read-batch', async () => {
        const secret = new Uint8Array(32).fill(59);
        const token = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'send-guest-parallel' });
        const credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
        const witness: AccountEncryptionCurrentnessResponse = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 100,
            pqEnrollmentAvailable: true,
        };
        const { serverId, account, obs } = await setupSettledAccount({ mode: 'e2ee', credentials, settledWitness: witness });
        try {
            const custodianId = 'other-owner-account';
            const guestMachineId = 'machine-foreign-parallel-1';
            const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(69));
            const recipient = installationRecipientAnswerFixture(keyPair, INSTALLATION_ID);
            const fingerprints = computeMachineInstallationKeyFingerprintsV1({
                installationMlDsa65PublicKey: decodeBase64(recipient.installationMlDsa65PublicKey, 'base64url'),
                installationXWingPublicKey: decodeBase64(recipient.installationXWingPublicKey, 'base64url'),
            });
            const foreignMachine = createMachineFixture({
                id: guestMachineId,
                createdAt: 1,
                updatedAt: 100,
                active: true,
                activeAt: Date.now(),
                revokedAt: null,
                replacedByMachineId: null,
                kind: 'persistent',
                installationId: INSTALLATION_ID,
                installationMlDsa65PublicKey: recipient.installationMlDsa65PublicKey,
                accessClass: 'full',
                availability: { kind: 'available' },
                metadataVersion: 1,
                daemonStateVersion: 1,
                metadata: {
                    host: 'guest-host',
                    platform: 'linux',
                    happyCliVersion: '0.3.0',
                    happyHomeDir: '/tmp/happier',
                    homeDir: '/tmp',
                    installationKeyFingerprint: fingerprints.installationKeyFingerprint,
                    installationXWingKeyFingerprint: fingerprints.installationXWingKeyFingerprint,
                } as never,
                access: {
                    custodian: { accountId: custodianId, displayName: 'Host' },
                    role: 'use',
                    resourceMode: 'e2ee',
                    accessState: 'ready',
                },
            });
            publishMachineActivity(foreignMachine, { active: true, activeAt: foreignMachine.activeAt }, []);
            storage.setState({
                isDataReady: true,
                profileScope: account.accountLifetime.scope,
                machineListStatusByServerId: { [serverId]: 'idle' },
            });
            storage.getState().applyMachines([foreignMachine], true, { sourceServerId: serverId, sourceAccountId: ACCOUNT_ID });
            const foreignRow = {
                ...createPlainMachineRowFixture({ id: guestMachineId, accountId: custodianId }),
                ...recipient,
                accessClass: 'full' as const,
                access: {
                    custodian: { accountId: custodianId, displayName: 'Host' },
                    role: 'use' as const,
                    resourceMode: 'e2ee' as const,
                    accessState: 'ready' as const,
                },
            };

            let releaseReadBatch!: () => void;
            const readBatchGate = new Promise<void>(resolve => { releaseReadBatch = resolve; });
            const events: string[] = [];
            let readBatchStarted = false;
            let currentnessStarted = false;
            const maybeRelease = () => {
                if (readBatchStarted && currentnessStarted) releaseReadBatch();
            };

            homes.answer(serverId, 'POST /v1/machines/read-batch', {
                select: async body => {
                    events.push('read-batch:start');
                    readBatchStarted = true;
                    maybeRelease();
                    await readBatchGate;
                    events.push('read-batch:end');
                    return {
                        body: await createMachineReadBatchResponseFixture(body, id => (id === guestMachineId ? foreignRow : null)).json(),
                    };
                },
            });
            homes.answer(serverId, '/v1/account/encryption/currentness', {
                select: () => {
                    events.push('currentness:start');
                    currentnessStarted = true;
                    maybeRelease();
                    return { body: witness };
                },
            });
            homes.answer(serverId, 'POST /v1/account/sign-ins/other-computer', {
                body: { token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'other-comp-parallel' }) },
            });
            homes.answer(serverId, MINT_PATH, {
                select: body => {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: 'auth-guest-parallel',
                            binding: mintBindingForEnvelope({
                                envelope,
                                machineId: guestMachineId,
                                custodianAccountId: custodianId,
                                admittedMachineRole: 'use',
                                accountEncryptionMode: 'e2ee',
                            }),
                            installationRecipient: { ...recipient, accessClass: 'full' },
                        }),
                    };
                },
            });
            homes.answer(serverId, EXEC_PATH, {
                select: body => {
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const env = ExternalActionRequestEnvelopeV2Schema.parse(parsed.envelope);
                    const openedTransport = openExternalActionInvocationTransportKeyV1({
                        authorization: parsed.executionAuthorization!,
                        machineId: guestMachineId,
                        installationId: INSTALLATION_ID,
                        serverIdentityId: HOME_ID,
                        installationXWing: installationXWingFixture(keyPair.secretKey),
                    });
                    const bind = makeAccountBinding(ACCOUNT_ID, env.requestId!);
                    return {
                        body: prepareExternalActionResponseV2({
                            binding: bind,
                            executedMachineId: guestMachineId,
                            material: openedTransport!,
                            request: env,
                            execution: { ok: true, result: { status: 'accepted', localId: 'msg-guest-par-1' } },
                            randomBytes: getRandomBytes,
                        }).response,
                    };
                },
            });

            // Safety release so a RED run fails the overlap assertion promptly instead of hanging.
            const fallbackTimer = setTimeout(() => releaseReadBatch(), 150);
            try {
                const res = await executeOriginalAccountMachineAction({
                    account,
                    actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                    requestId: 'req-guest-par-1',
                    machineId: guestMachineId,
                    sessionTarget: { kind: 'session', sessionId: SESSION_ID },
                    input: { sessionId: SESSION_ID, localId: 'msg-guest-par-1', message: 'guest parallel' },
                    invocation: makeInvocation('req-guest-par-1'),
                });
                expect(res, JSON.stringify(res)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'msg-guest-par-1' } });
                expect(events.indexOf('currentness:start')).toBeGreaterThanOrEqual(0);
                expect(events.indexOf('read-batch:end')).toBeGreaterThanOrEqual(0);
                expect(events.indexOf('currentness:start'), JSON.stringify(events)).toBeLessThan(events.indexOf('read-batch:end'));
            } finally {
                clearTimeout(fallbackTimer);
            }
        } finally {
            obs.dispose();
            account.dispose();
        }
    });
});
