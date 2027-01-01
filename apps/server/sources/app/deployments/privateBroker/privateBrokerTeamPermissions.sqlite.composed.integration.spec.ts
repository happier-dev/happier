import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { applyTeamGroupContributionInTx, type TeamGroupContribution } from '@/app/teams/groups/groupContributions';
import { archiveTeamGroupForActorInTx } from '@/app/teams/groups/groupService';
import { inTx } from '@/storage/inTx';
import { archiveTeamInTx, restoreTeamInTx } from '@/app/teams/lifecycle';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { Client } from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { BrokerMachineCredentialSuccessV1Schema, createBrokerMachineCredentialSealContextV1 } from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema, readBrokerEntryHeaderV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BrokerPermissionEnrollmentSuccessV1Schema, createBrokerPersonPressSigningInputV1, HOME_BROKER_PERMISSIONS_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from '@happier-dev/protocol/plugins/installations/manifests';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { mutateQualifiedConnectedServiceCredential, readQualifiedConnectedAccountSourceIdentityInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { inReadSnapshot } from '@/storage/inTx';
import { projectTeamCredentialUsageSourceMemberKey } from '@/app/teams/credentials/sourceResolution';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { enableMonitoring } from '@/app/api/utils/enableMonitoring';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { decodeTeamCredentialRecipientMaterial } from '@/app/teams/credentials/recipientMaterialStorage';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { parseTeamCredentialDirectMaterialStoredV1, teamCredentialDirectMaterialPathV1, TeamCredentialBrokerPermissionPreparationV1Schema, TeamCredentialBrokerPermissionReadV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { prepareInstalledBrokerEntry, publishInstalledPlainBrokerSigner } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { plainInstalledBrokerSignerKey } from '../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import type { LazyActionAccountContext } from '../../../../../ui/sources/sync/ops/actions/actionAccountContext';
import { createUiConnectedAccountBroker } from '../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker';
import * as appPermission from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';

const deviceValues = vi.hoisted(() => new Map<string, string>());
// Only the installed App may sign for an Account without encryption.
vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});
vi.mock('expo-updates', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => deviceValues.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { deviceValues.set(key, value); },
    deleteItemAsync: async (key: string) => { deviceValues.delete(key); },
}));
vi.mock('@react-native-async-storage/async-storage', () => {
    const values = new Map<string, string>();
    return { default: {
        getItem: async (key: string) => values.get(key) ?? null,
        setItem: async (key: string, value: string) => { values.set(key, value); },
        removeItem: async (key: string) => { values.delete(key); },
    } };
});

const { prepareInstalledBrokerPermission } = appPermission;
import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';
import { defineBrokerHostedOperation } from './privateBrokerJobs';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { connectPrivateBrokerStore } from './privateBrokerStore';

const encode = (value: Uint8Array) => encodeBase64(value, 'base64url');

it('enrolls only an installation certified by the entry owner', () => exercisePermissions(true));
it('refuses another key for an enrolled Team member without the predecessor, and accepts an explicit replacement',
    () => exercisePermissions(false));
it('still compares a member key with the one the sharer allowed before their own signing key changed',
    () => exercisePermissions(false, true));

async function exercisePermissions(machine: boolean, sharerChangesKey = false) {
    const brokerOrigin = 'https://broker.example.test';
    const submitToken = encode(randomBytes(32));
    const home = await createLightSqliteHarness({
        initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-team-permission-',
        env: {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        },
    });
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const makeAccount = async () => {
            const secret = randomBytes(32);
            const publicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret));
            const { id } = await db.account.create({
                data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.from(publicKey) },
            });
            return { id, secret, publicKey: encode(publicKey) };
        };
        const sharer = await makeAccount();
        const member = await makeAccount();
        const otherMember = await makeAccount();
        const intruder = await makeAccount();
        const team = await db.team.create({ data: { name: 'Credential Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: sharer.id, role: 'owner' },
            { teamId: team.id, accountId: otherMember.id, role: 'member' },
        ] });
        const token = await createAccountTokenForTests(sharer.id, { kind: 'account', authority: 'present_user' });
        const authority = {
            homeId, accountId: sharer.id, encryptionMode: 'e2ee' as const, isCurrent: () => true,
            credentials: { token, secret: encode(sharer.secret) },
        };

        const storage = await createBrokerTestDatabase();
        try {
            const brokerId = 'team-broker';
            const pluginId = 'test.team-broker';
            const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'publish' });
            const readActionId = formatQualifiedPluginActionId({ pluginId, localId: 'inspect' });
            const keyId = 'team-wrapping-key';
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const wrappingKey = { keyId, publicKey: encode(publicKey) };
            const fetchProvider = vi.fn<typeof fetch>(async (url, init) => {
                if (machine) {
                    expect(new URL(String(url)).pathname).toBe('/oauth/token');
                    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body);
                    expect(new URLSearchParams(body).get('refresh_token') === 'broker-refresh-fixture').toBe(true);
                    return Response.json({ access_token: 'broker-renewed-access', refresh_token: 'broker-renewed-refresh', expires_in: 3600 });
                }
                return Response.json({ id: 'private-provider-result' });
            });
            const requesters: object[] = [];
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, resolveProviderAddresses: async () => ['93.184.216.34'], key: { keyId, publicKey, privateKey }, brokerId, proofLifetimeMs: 55_000,
                submissionTokens: [{ homeId, token: submitToken }], fetchProvider,
                hostedContributions: [{
                    pluginId,
                    readCredentialLifecycle: (service, mode) => service === 'fixture' && mode === 'token' ? {
                        async materialize({ credentialValues }) { return credentialValues.apiKey!; },
                        async refresh() { throw new Error('Static credential cannot refresh'); },
                    } : undefined,
                    operations: [defineBrokerHostedOperation({
                        id: 'publish', actionId, effect: 'write', allowsSessionRequester: true,
                        inputSchema: z.strictObject({ text: z.string() }),
                        authenticationModeIds: { fixture: ['token'] },
                        async run({ input, http, signal, requester, credentials }) {
                            requesters.push(requester);
                            await http.request({
                                url: 'https://provider.example.test/post', method: 'POST', redirect: 'error',
                                body: new TextEncoder().encode(JSON.stringify(input)),
                                headers: { authorization: `Bearer ${credentials[0]!.grant}` },
                            }, { signal });
                            return { posted: true, providerResult: 'private-provider-result' };
                        },
                    }), defineBrokerHostedOperation({
                        id: 'inspect', actionId: readActionId, effect: 'read', allowsSessionRequester: true,
                        inputSchema: z.strictObject({ name: z.string() }),
                        authenticationModeIds: { fixture: ['token'] },
                        async run({ input }) { return { inspected: input.name }; },
                    })],
                }],
            });
            const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
            enableMonitoring(homeApi);
            const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(brokerOrigin);
                const reply = await broker.app.inject({
                    method: 'POST', url: url.pathname, headers: Object.fromEntries(new Headers(init?.headers)),
                    payload: String(init?.body),
                });
                return new Response(reply.body, { status: reply.statusCode });
            });
            try {
                registerAccountEncryptionRoutes(homeApi);
                registerQualifiedConnectedAccountCredentialRoutesV4(homeApi);
                registerHomeBrokerRoutes(homeApi);
                registerTeamMemberRoutes(homeApi);
                registerTeamCredentialResourceRoutes(homeApi);
                const post = (url: string, payload: object, bearer = token) => homeApi.inject({
                    method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
                });
                const account = { service: { pluginId, localId: 'fixture' }, accountId: 'connected-fixture' };
                const resourceId = randomUUID();
                const selected = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey,
                    entry: {
                        entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                        ref: account,
                    },
                    secret: { credentialValues: { apiKey: 'fixture-key' }, configurationValues: {} },
                });
                if (!selected) throw new Error('Expected the sharer to sign the entry');
                const entry = await post(HOME_BROKER_ENTRIES_PATH_V1, selected.enrollment);
                expect(entry.statusCode, entry.body).toBe(201);

                type PermissionInput = Parameters<typeof prepareInstalledBrokerPermission>[1];
                const control = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey, entries: [selected],
                    subject: {
                        kind: 'schedule', automationId: randomUUID(), triggerId: AutomationTriggerIdSchema.parse(randomUUID()), triggerRevision: 0,
                        schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 },
                    },
                    actionId, input: { text: 'Approved text' }, endsAt: Date.now() + 120_000,
                });
                if (!control) throw new Error('Expected the App to sign the schedule control');
                const acceptedControl = await post(HOME_BROKER_PERMISSIONS_PATH_V1, control.enrollment);
                expect(acceptedControl.statusCode, acceptedControl.body).toBe(201);

                const signForMember = async (
                    accountId: string, signingPublicKey: string, replaces?: PermissionInput['replaces'], selectedEntry = selected, shareId: string = resourceId,
                ) => {
                    const candidate = await prepareInstalledBrokerPermission(authority, {
                        brokerId, wrappingKey, entries: [selectedEntry], replaces,
                        subject: { kind: 'person', teamId: team.id, resourceId: shareId, accountId, signingPublicKey },
                    });
                    expect(candidate, 'The App must sign a permission for a first-time Team member').not.toBeNull();
                    return candidate!;
                };
                const admit = (candidate: NonNullable<Awaited<ReturnType<typeof prepareInstalledBrokerPermission>>>) =>
                    post(HOME_BROKER_PERMISSIONS_PATH_V1, candidate.enrollment);
                const expectEnrolled = async (candidate: NonNullable<Awaited<ReturnType<typeof prepareInstalledBrokerPermission>>>) => {
                    const response = await admit(candidate);
                    expect(response.statusCode, response.body).toBe(201);
                    expect(BrokerPermissionEnrollmentSuccessV1Schema.parse(response.json()))
                        .toEqual({ ok: true, ...candidate.ref });
                };

                if (machine) {
                    const installation = installationKeyPairFixture(randomBytes(32));
                    const installationMlDsa65Pk = encode(installation.publicKey);
                    const recipient = await createXWingDraft11Recipient(randomBytes(32));
                    const installationXWingPk = encode(recipient.publicKey);
                    async function certifyInstallation(account: typeof sharer, accountId: string) {
                        const binding = await signMachineInstallationBindingV1({
                            payload: { v: 1, homeId, accountId, machineId: randomUUID(), installationId: randomUUID(),
                                installationMlDsa65Pk, installationXWingPk },
                            accountMlDsa65Pk: account.publicKey, recoverySecret: account.secret, randomBytes,
                        });
                        if (!binding) throw new Error('Expected the Account to certify the machine');
                        return binding;
                    }
                    async function prepareMachinePermission(binding: Awaited<ReturnType<typeof certifyInstallation>>, entry = selected) {
                        const input = {
                            brokerId, wrappingKey, entries: [entry],
                            subject: { kind: 'machine', binding },
                        } as const;
                        const permission = await prepareInstalledBrokerPermission(authority, input);
                        expect(Boolean(permission), 'the installed Account can prepare an exact machine permission').toBe(true);
                        return permission!;
                    }
                    const installed = await prepareMachinePermission(await certifyInstallation(sharer, sharer.id));
                    await expectEnrolled(installed);
                    const forgedMachine = await prepareMachinePermission(await certifyInstallation(intruder, sharer.id));
                    const other = await prepareMachinePermission(await certifyInstallation(sharer, sharer.id));
                    const enrollBatch = (...candidates: ReadonlyArray<typeof installed>) => post(
                        HOME_BROKER_PERMISSIONS_PATH_V1, { machinePermissions: candidates.map(candidate => candidate.enrollment) },
                    );
                    const mixed = await enrollBatch(other, forgedMachine);
                    expect(mixed.statusCode).toBe(403);
                    expect(mixed.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
                    await expectEnrolled(other);

                    const further = await Promise.all(Array.from({ length: 22 }, async () =>
                        prepareMachinePermission(await certifyInstallation(sharer, sharer.id))));
                    const small = further.slice(0, 2);
                    const batch = further.slice(2);
                    const queries = vi.spyOn(Client.prototype, 'query');
                    let first: Awaited<ReturnType<typeof enrollBatch>>;
                    try {
                        expect((await enrollBatch(...small)).statusCode).toBe(201);
                        const smallQueryCount = queries.mock.calls.length;
                        expect(smallQueryCount).toBeGreaterThan(0);
                        queries.mockClear();
                        first = await enrollBatch(...batch);
                        expect(queries.mock.calls).toHaveLength(smallQueryCount);
                    } finally {
                        queries.mockRestore();
                    }
                    expect(first.statusCode).toBe(201);
                    const accepted = { ok: true, permissions: batch.map(candidate => candidate.ref) };
                    expect(first.json()).toEqual(accepted);
                    const replay = await enrollBatch(...batch);
                    expect(replay.statusCode).toBe(200);
                    expect(replay.json()).toEqual(accepted);

                    const refusedMachine = await admit(forgedMachine);
                    expect(refusedMachine.statusCode).toBe(403);
                    expect(refusedMachine.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });

                    const codex = await prepareInstalledBrokerEntry(authority, {
                        brokerId, wrappingKey,
                        entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'oauth', destination: null, settings: {},
                            ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'codex-fixture' },
                        },
                        secret: {
                            credentialValues: {
                                accessToken: 'broker-access-fixture', refreshToken: 'broker-refresh-fixture',
                                expiresAtMs: '1', idToken: 'broker-identity-fixture',
                            },
                            configurationValues: {},
                        },
                    });
                    if (!codex?.enrollment.sealedSecret || 'owner' in codex.enrollment.entry) throw new Error('Expected an Account entry');
                    // Seed the already connected entry whose OAuth vendor sign-in is outside this delivery journey.
                    const store = await connectPrivateBrokerStore(storage.url);
                    try {
                        expect(await store.enrollEntry(readBrokerEntryHeaderV1(codex.enrollment.entry), codex.enrollment.sealedSecret, codex.entryDigest)).toBe(true);
                    } finally {
                        await store.close();
                    }
                    const binding = await certifyInstallation(sharer, sharer.id);
                    const permission = await prepareMachinePermission(binding, codex);
                    await expectEnrolled(permission);
                    const delivery = {
                        v: 1 as const, brokerId, homeId, accountId: sharer.id, entryDigest: codex.entryDigest,
                        permission: permission.ref, operationId: randomUUID(),
                    };
                    const job = (body: typeof delivery, secretKey = installation.secretKey, issuedAt = Date.now()) => {
                        const proof = {
                            v: 1 as const, alg: 'ml-dsa-65-machine-installation-v1' as const,
                            machineId: binding.machineId, installationId: binding.installationId,
                            issuedAt, nonce: randomUUID(), method: 'POST' as const, path: HOME_BROKER_JOBS_PATH_V1,
                            bodySha256Base64Url: createHash('sha256')
                                .update(stringifyPluginInstallationManifestCanonicalJsonV1(body)).digest('base64url'),
                        };
                        const signatureBase64Url = encode(signMachineInstallationMessage(
                            createPluginInstallationManifestPublisherSigningInputV1({ proof }), secretKey,
                        ));
                        const publisher = encode(Buffer.from(JSON.stringify({ proof: { ...proof, signatureBase64Url } })));
                        return { delivery: body, publisher };
                    };
                    const signedJob = job(delivery);
                    const delivered = await post(HOME_BROKER_JOBS_PATH_V1, signedJob);
                    expect(delivered.statusCode, delivered.body).toBe(200);
                    const { result } = BrokerMachineCredentialSuccessV1Schema.parse(delivered.json());
                    expect(delivered.body.includes('broker-renewed-access')).toBe(false);
                    const opened = await openXWingBoxV1WithPortableKem({
                        envelope: Buffer.from(result.sealedCredential, 'base64url'), recipient, purpose: 'team-credential',
                        context: createBrokerMachineCredentialSealContextV1(delivery, binding.installationId),
                    });
                    const grant = JSON.parse(new TextDecoder().decode(opened ?? undefined));
                    expect(grant.values.accessToken === 'broker-renewed-access').toBe(true);
                    expect(Object.hasOwn(grant.values, 'refreshToken')).toBe(false);
                    expect((await post(HOME_BROKER_JOBS_PATH_V1, signedJob)).json()).toEqual(delivered.json());
                    const refused = await post(HOME_BROKER_JOBS_PATH_V1,
                        job({ ...delivery, operationId: randomUUID() }, installationKeyPairFixture(randomBytes(32)).secretKey));
                    expect(refused.statusCode, refused.body).toBe(403);
                    expect(refused.json()).toMatchObject({ errorCode: 'broker_machine_credential_permission_denied' });
                    const wrongEntry = await post(HOME_BROKER_JOBS_PATH_V1,
                        job({ ...delivery, operationId: randomUUID(), entryDigest: selected.entryDigest }));
                    expect(wrongEntry.statusCode, wrongEntry.body).toBe(403);
                    expect(wrongEntry.json()).toMatchObject({ errorCode: 'broker_machine_credential_permission_denied' });
                    const otherToken = await createAccountTokenForTests(intruder.id, { kind: 'account', authority: 'present_user' });
                    const wrongAccount = await post(HOME_BROKER_JOBS_PATH_V1, job(delivery), otherToken);
                    expect(wrongAccount.statusCode).toBe(403);
                    expect(wrongAccount.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
                    for (const offset of [-120_000, 45_000]) {
                        const inHomeWindow = await post(HOME_BROKER_JOBS_PATH_V1,
                            job({ ...delivery, operationId: randomUUID() }, installation.secretKey, Date.now() + offset));
                        expect.soft(inHomeWindow.statusCode, inHomeWindow.body).toBe(200);
                    }
                    const expired = await post(HOME_BROKER_JOBS_PATH_V1,
                        job({ ...delivery, operationId: randomUUID() }, installation.secretKey, Date.now() - 301_000));
                    expect(expired.statusCode).toBe(403);
                    expect(expired.json()).toMatchObject({ errorCode: 'broker_machine_credential_permission_denied' });
                    expect(fetchProvider).toHaveBeenCalledTimes(1);
                    return;
                }

                const original = await signForMember(member.id, member.publicKey);
                await expectEnrolled(original);
                if (sharerChangesKey) {
                    const nextSecret = randomBytes(32);
                    const nextAuthority = { ...authority, credentials: { token, secret: encode(nextSecret) } };
                    const change = await signBrokerSignerChange({
                        brokerId, homeId, accountId: sharer.id, signingPublicKey: sharer.publicKey,
                        nextSigningPublicKey: encode(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(nextSecret))), issuedAt: Date.now(),
                    }, async bytes => encode(await signAccountMlDsa65(bytes, deriveAccountSigningSeedV2(sharer.secret), randomBytes)));
                    const changed = await broker.app.inject({ method: 'POST', url: BROKER_ENTRIES_PATH_V1,
                        headers: { authorization: `Bearer ${submitToken}` }, payload: change });
                    expect.soft(changed.statusCode, `The service accepts the change: ${changed.body}`).toBe(200);

                    const later = await prepareInstalledBrokerEntry(nextAuthority, {
                        brokerId, wrappingKey,
                        entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                            ref: { ...account, accountId: 'connected-after-change' },
                        },
                        secret: { credentialValues: { apiKey: 'fixture-key-after-change' }, configurationValues: {} },
                    });
                    if (!later) throw new Error('Expected the sharer to sign with the next key');
                    const connected = await post(HOME_BROKER_ENTRIES_PATH_V1, later.enrollment);
                    expect(connected.statusCode, connected.body).toBe(201);
                    const swapped = await prepareInstalledBrokerPermission(nextAuthority, {
                        brokerId, wrappingKey, entries: [later],
                        subject: { kind: 'person', teamId: team.id, resourceId, accountId: member.id, signingPublicKey: intruder.publicKey },
                    });
                    if (!swapped) throw new Error('Expected the App to sign the permission');
                    const refused = await admit(swapped);
                    expect.soft(refused.statusCode, `Another member key needs the earlier permission: ${refused.body}`).toBe(403);
                    expect.soft(refused.json()).toMatchObject({
                        errorCode: 'broker_signer_unavailable', details: { previousPermission: original.ref },
                    });
                    return;
                }
                const substitute = await signForMember(member.id, intruder.publicKey);
                const unapproved = await admit(substitute);
                expect(unapproved.statusCode, unapproved.body).toBe(403);
                expect(unapproved.json()).toMatchObject({
                    errorCode: 'broker_signer_unavailable', details: { previousPermission: original.ref },
                });
                // The first enrollment succeeds before the Home stores its recipient row.
                await expectEnrolled(await signForMember(otherMember.id, otherMember.publicKey));
                const other = await signForMember(otherMember.id, otherMember.publicKey);
                await expectEnrolled(other);
                const livePermissions = async (shareId: string = resourceId, memberId = otherMember.id) => {
                    const { rows } = await storage.database.query<{ id: string }>(`
                        SELECT target #>> '{permission,permissionId}' AS id
                        FROM broker_credential_binding
                        WHERE target->>'kind' = 'permission' AND NOT withdrawn
                          AND scope->>'homeId' = $1 AND scope->>'accountId' = $2
                          AND target #>> '{permission,subject,resourceId}' = $3
                          AND target #>> '{permission,subject,accountId}' = $4
                    `, [homeId, sharer.id, shareId, memberId]);
                    return rows.map(({ id }) => id);
                };
                expect(await livePermissions()).toEqual([other.ref.permissionId]);
                const stored = {
                    t: 'broker_permission',
                    permission: other.enrollment.permission,
                    signature: other.enrollment.signature,
                };
                expect(parseTeamCredentialDirectMaterialStoredV1(stored)).toEqual(stored);
                const storedBytes = Buffer.from(JSON.stringify(stored));
                expect(await mutateQualifiedConnectedServiceCredential({
                    accountId: sharer.id, ref: account, authenticationModeId: 'token', expectedCredentialRevision: null,
                    content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        kind: 'connected_service_credential', material: { type: 'legacy', secret: sharer.secret },
                        payload: { entryDigest: selected.entryDigest }, randomBytes,
                    }) },
                    metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' }, directExportContract: null,
                })).toMatchObject({ status: 'written' });
                const identity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, {
                    accountId: sharer.id, ref: account,
                }));
                if (!identity) throw new Error('Expected the Home credential source');
                const source = {
                    v: 1 as const, kind: 'connected_account' as const,
                    target: { kind: 'account' as const, account }, credentialIncarnation: identity.incarnation,
                };
                const sourceMemberKey = projectTeamCredentialUsageSourceMemberKey(source);
                if (!sourceMemberKey) throw new Error('Expected the connected Account source member');
                await db.teamCredentialResource.create({ data: {
                    id: resourceId, teamId: team.id, custodianAccountId: sharer.id,
                    displayName: storedPlainPrivateLabel('Broker account'), disclosureCeiling: 'brokered_only',
                    sourceBindingJson: JSON.stringify(source), allMembersDeliveryMode: 'brokered',
                    sessionUsePolicy: 'personal_allowed',
                } });
                const list = (bearer = token) => post(homeDomainActionPathForMethod('teams.credentials.list', 'POST'), {
                    scope: 'custodian', projection: 'broker-permissions',
                }, bearer);
                const forSharer = await list();
                expect.soft(forSharer.statusCode, forSharer.body).toBe(200);
                expect.soft(forSharer.json().brokerPermissionSources).toEqual([{ id: resourceId, teamId: team.id, source }]);
                const memberDirectoryToken = await createAccountTokenForTests(otherMember.id, { kind: 'account', authority: 'present_user' });
                await db.teamCredentialResource.update({ where: { id: resourceId }, data: { allMembersDeliveryMode: null } });
                expect.soft((await list()).json().brokerPermissionSources).toEqual([{ id: resourceId, teamId: team.id, source }]);
                await db.teamCredentialResource.update({ where: { id: resourceId }, data: { allMembersDeliveryMode: 'brokered' } });
                const forMember = await list(memberDirectoryToken);
                expect.soft(forMember.statusCode, forMember.body).toBe(200);
                expect.soft(forMember.json().brokerPermissionSources).toEqual([]);
                const catalog = async (bearer = memberDirectoryToken) => {
                    const reply = await post(homeDomainActionPathForMethod('teams.credentials.entitled.list', 'POST'), {
                        teamId: team.id, resourceId,
                    }, bearer);
                    expect(reply.statusCode, reply.body).toBe(200);
                    return reply.json().resources[0];
                };
                expect.soft(await catalog()).toMatchObject({
                    id: resourceId,
                    readiness: { kind: 'source_unavailable', reason: 'share_again_required' },
                    recoveryAction: 'source_owner_action',
                    connectedServiceSelections: [],
                });
                const tuple = { resourceId, recipientAccountId: otherMember.id, sourceMemberKey };
                const materialUrl = teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId });
                const get = (url: string, bearer = token) => homeApi.inject({
                    method: 'GET', url, headers: { authorization: `Bearer ${bearer}` },
                });
                const write = (payload: object, url = materialUrl) => homeApi.inject({
                    method: 'PUT', url, headers: { authorization: `Bearer ${token}` }, payload,
                });
                const readPreparation = async (url = materialUrl) => {
                    const reply = await get(`${url}?view=broker-permission-preparation`);
                    expect(reply.statusCode, reply.body).toBe(200);
                    return reply.json();
                };
                await db.account.update({ where: { id: otherMember.id }, data: { encryptionMode: 'plain' } });
                expect.soft((await readPreparation()).recipients).toEqual([]);
                await db.account.update({ where: { id: otherMember.id }, data: { encryptionMode: 'e2ee' } });
                const before = await readPreparation();
                expect(before).toMatchObject({
                    resourceRevision: 0, sourceMemberKey, sourceVersion: identity.credentialRevision,
                    recipients: expect.arrayContaining([expect.objectContaining({ accountId: otherMember.id, previous: null })]),
                });
                const writePermission = async (recipientId: string, candidate: typeof other, url = materialUrl) => {
                    const prep = await readPreparation(url);
                    const recipient = prep.recipients.find((row: { accountId: string }) => row.accountId === recipientId);
                    if (!recipient) throw new Error('Expected the existing material preparation to list the entitled member');
                    const stored = { t: 'broker_permission', permission: candidate.enrollment.permission, signature: candidate.enrollment.signature };
                    const reply = await write({ items: [{
                        recipientAccountId: recipientId, sourceMemberKey: prep.sourceMemberKey, sourceVersion: prep.sourceVersion,
                        recipientMode: recipient.recipientMode, recipientContentPublicKeyFingerprint: recipient.fingerprint,
                        stored, expectedResourceRevision: prep.resourceRevision,
                        expectedStoredSourceVersion: recipient.storedSourceVersion, expectedPublishedSourceVersion: null,
                    }] }, url);
                    expect(reply.statusCode, reply.body).toBe(200);
                    expect(reply.json().results).toEqual([{ status: 'stored', recipientAccountId: recipientId,
                        sourceMemberKey: prep.sourceMemberKey, sourceVersion: prep.sourceVersion }]);
                };
                for (const recipientMode of ['plain', 'e2ee'] as const) {
                    expect(decodeTeamCredentialRecipientMaterial({ ...tuple, recipientMode }, storedBytes)).toEqual({ ok: true, stored });
                }
                const wrongPredecessor = await signForMember(member.id, intruder.publicKey, other.ref);
                expect((await admit(wrongPredecessor)).statusCode).toBe(403);
                const reconnected = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey,
                    entry: {
                        entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                        ref: account,
                    },
                    secret: { credentialValues: { apiKey: 'replacement-fixture-key' }, configurationValues: {} },
                });
                if (!reconnected) throw new Error('Expected the App to sign the reconnected entry');
                const connection = await post(HOME_BROKER_ENTRIES_PATH_V1, reconnected.enrollment);
                expect(connection.statusCode, connection.body).toBe(201);
                const replacementSecret = randomBytes(32);
                const replacementKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(replacementSecret));
                const predecessorShareId = randomUUID();
                const predecessor = await signForMember(member.id, member.publicKey, undefined, selected, predecessorShareId);
                await expectEnrolled(predecessor);
                const noPredecessor = await admit(await signForMember(member.id, encode(replacementKey), undefined, reconnected));
                expect.soft(noPredecessor.statusCode).toBe(403);
                expect.soft(noPredecessor.json()).toMatchObject({
                    errorCode: 'broker_signer_unavailable', details: { previousPermission: predecessor.ref },
                });
                const explicit = await signForMember(member.id, encode(replacementKey), predecessor.ref, reconnected);
                expect(fetchProvider).not.toHaveBeenCalled();

                const sessionId = randomUUID();
                await db.session.create({ data: {
                    id: sessionId, tag: sessionId, accountId: otherMember.id, metadata: '{}',
                    metadataVersion: 1, agentState: null, agentStateVersion: 0,
                } });
                const memberToken = await createAccountTokenForTests(otherMember.id, { kind: 'account', authority: 'present_user' });
                const prepareUse = appPermission.prepareInstalledBrokerPersonPress;
                expect(typeof prepareUse, 'The App must produce a signed person press').toBe('function');
                const press = await prepareUse({
                    ...authority, accountId: otherMember.id,
                    credentials: { token: memberToken, secret: encode(otherMember.secret) },
                }, {
                    enrollment: other.enrollment, ownerSigningPublicKey: sharer.publicKey,
                    wrappingKey, actionId, operationId: randomUUID(), sessionId,
                    input: { text: 'Member authored text' }, expiresAt: Date.now() + 30_000,
                });
                if (!press) throw new Error('Expected the App to sign the member press');
                try {
                    const foreignSessionId = randomUUID();
                    await db.session.create({ data: {
                        id: foreignSessionId, tag: foreignSessionId, accountId: intruder.id, metadata: '{}',
                        metadataVersion: 1, agentState: null, agentStateVersion: 0,
                    } });
                    const foreignPress = await prepareUse({
                        ...authority, accountId: otherMember.id,
                        credentials: { token: memberToken, secret: encode(otherMember.secret) },
                    }, {
                        enrollment: other.enrollment, ownerSigningPublicKey: sharer.publicKey,
                        wrappingKey, actionId, operationId: randomUUID(), sessionId: foreignSessionId,
                        input: { text: 'Member authored text' }, expiresAt: Date.now() + 30_000,
                    });
                    if (!foreignPress) throw new Error('Expected the App to sign the member press');
                    try {
                        const foreignResult = await post(HOME_BROKER_JOBS_PATH_V1, foreignPress.job, memberToken);
                        expect(foreignResult.statusCode, foreignResult.body).toBe(403);
                        expect(foreignResult.json().errorCode).toBe('session_access_session_not_found');
                    } finally {
                        foreignPress.close();
                    }
                    const wrongBearer = await post(HOME_BROKER_JOBS_PATH_V1, press.job);
                    expect(wrongBearer.statusCode).toBe(403);
                    const unsigned = await post(HOME_BROKER_JOBS_PATH_V1, {
                        ...press.job, press: { request: press.job.press.request },
                    }, memberToken);
                    expect(unsigned.statusCode).toBe(403);
                    const tampered = await post(HOME_BROKER_JOBS_PATH_V1, {
                        ...press.job,
                        press: { ...press.job.press, request: { ...press.job.press.request, operationId: randomUUID() } },
                    }, memberToken);
                    expect(tampered.statusCode).toBe(403);
                    expect(fetchProvider).not.toHaveBeenCalled();

                    const relayCount = transport.mock.calls.length;
                    const unlinked = await post(HOME_BROKER_JOBS_PATH_V1, press.job, memberToken);
                    expect(unlinked.statusCode, unlinked.body).toBe(403);
                    expect(transport).toHaveBeenCalledTimes(relayCount);
                    expect(fetchProvider).not.toHaveBeenCalled();

                    await writePermission(otherMember.id, other);
                    expect.soft(await catalog()).toMatchObject({
                        id: resourceId,
                        readiness: { kind: 'available' },
                        connectedServiceSelections: [{ source: 'team_resource', resourceId, deliveryMode: 'brokered' }],
                    });
                    const permission = await get(`${materialUrl}?view=broker-permission`, memberToken);
                    expect(permission.statusCode, permission.body).toBe(200);
                    expect.soft(permission.json()).toEqual({ account, ownerSigningPublicKey: sharer.publicKey, stored });
                    const absent = await get(`${materialUrl}?view=broker-permission`);
                    expect(absent.statusCode).toBe(404);
                    const wrongShare = await post(HOME_BROKER_JOBS_PATH_V1, { ...press.job, resourceId: randomUUID() }, memberToken);
                    expect(wrongShare.statusCode, wrongShare.body).toBe(403);
                    const wrongRef = await post(HOME_BROKER_JOBS_PATH_V1, { ...press.job, permission: explicit.ref }, memberToken);
                    expect(wrongRef.statusCode, wrongRef.body).toBe(403);
                    expect(transport).toHaveBeenCalledTimes(relayCount);

                    const storedForUse = TeamCredentialBrokerPermissionReadV1Schema.parse(permission.json());
                    const linked = await prepareUse({
                        ...authority, accountId: otherMember.id,
                        credentials: { token: memberToken, secret: encode(otherMember.secret) },
                    }, {
                        enrollment: storedForUse.stored, ownerSigningPublicKey: storedForUse.ownerSigningPublicKey,
                        wrappingKey, actionId, operationId: randomUUID(), sessionId,
                        input: { text: 'Member authored text' }, expiresAt: Date.now() + 30_000,
                    });
                    if (!linked) throw new Error('Expected the App to sign the member press using the share');
                    try {
                        // Somebody else signs an own press around the member's sealed input, with an own entry and permission.
                        const own = await signForMember(intruder.id, intruder.publicKey, undefined, reconnected, randomUUID());
                        await expectEnrolled(own);
                        const ownPress = await prepareUse({
                            ...authority, accountId: intruder.id,
                            credentials: {
                                token: await createAccountTokenForTests(intruder.id, { kind: 'account', authority: 'present_user' }),
                                secret: encode(intruder.secret),
                            },
                        }, {
                            enrollment: own.enrollment, ownerSigningPublicKey: sharer.publicKey,
                            wrappingKey, actionId, operationId: linked.job.press.request.operationId, sessionId: null,
                            input: { text: 'Member authored text' }, expiresAt: Date.now() + 30_000,
                        });
                        if (!ownPress) throw new Error('Expected the App to sign the other person\'s press');
                        const { press: { request: ownRequest }, permission: ownRef } = ownPress.job;
                        ownPress.close();
                        expect(ownRequest.inputDigest).toBe(linked.job.press.request.inputDigest);
                        const { sealedInput } = linked.job;
                        const moved = await transport(new URL(BROKER_JOBS_PATH_V1, brokerOrigin), {
                            headers: transport.mock.calls[0]?.[1]?.headers,
                            body: JSON.stringify({ ...ownPress.job, sealedInput, press: {
                                request: ownRequest,
                                signature: encode(await signAccountMlDsa65(
                                    createBrokerPersonPressSigningInputV1(ownRequest, ownRef, sealedInput),
                                    deriveAccountSigningSeedV2(intruder.secret), randomBytes,
                                )),
                            } }),
                        });
                        expect(fetchProvider).not.toHaveBeenCalled();
                        expect(moved.status).toBe(403);
                        expect(await moved.json()).toMatchObject({ errorCode: 'broker_operation_unavailable' });

                        const first = await post(HOME_BROKER_JOBS_PATH_V1, linked.job, memberToken);
                        expect(first.statusCode, first.body).toBe(200);
                        expect(first.body).not.toContain('private-provider-result');
                        expect(first.body).not.toContain('fixture-key');
                        expect(linked.openResult(BrokerJobSuccessV1Schema.parse(first.json()).result)?.result)
                            .toEqual({ posted: true, providerResult: 'private-provider-result' });
                        expect(requesters).toEqual([{ accountId: otherMember.id, sessionId }]);
                        const replay = await post(HOME_BROKER_JOBS_PATH_V1, linked.job, memberToken);
                        expect(replay.statusCode, replay.body).toBe(200);
                        expect(replay.json()).toEqual(first.json());
                        expect(fetchProvider).toHaveBeenCalledTimes(1);
                        expect(new Headers(fetchProvider.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer fixture-key');
                    } finally { linked.close(); }

                    const inspect = await prepareUse({
                        ...authority, accountId: otherMember.id,
                        credentials: { token: memberToken, secret: encode(otherMember.secret) },
                    }, {
                        enrollment: other.enrollment, ownerSigningPublicKey: sharer.publicKey,
                        wrappingKey, actionId: readActionId, operationId: randomUUID(), sessionId: null,
                        input: { name: 'another operation' }, expiresAt: Date.now() + 30_000,
                    });
                    if (!inspect) throw new Error('The same member permission must sign a second hosted operation');
                    try {
                        const reply = await post(HOME_BROKER_JOBS_PATH_V1, inspect.job, memberToken);
                        expect(reply.statusCode, reply.body).toBe(200);
                        expect(inspect.openResult(BrokerJobSuccessV1Schema.parse(reply.json()).result)?.result)
                            .toEqual({ inspected: 'another operation' });
                    } finally {
                        inspect.close();
                    }

                    expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resourceId } })).toBe(2);

                    await db.teamCredentialResource.update({ where: { id: resourceId }, data: { enabled: false } });
                    const beforeDisabled = transport.mock.calls.length;
                    const disabled = await post(HOME_BROKER_JOBS_PATH_V1, press.job, memberToken);
                    expect(disabled.statusCode, disabled.body).toBe(403);
                    expect(disabled.json().errorCode).toBe('team_credential_disabled');
                    expect(transport).toHaveBeenCalledTimes(beforeDisabled);
                    await db.teamCredentialResource.update({ where: { id: resourceId }, data: { enabled: true } });

                    const countPress = async () => {
                        const signed = await prepareUse({
                            ...authority, accountId: otherMember.id,
                            credentials: { token: memberToken, secret: encode(otherMember.secret) },
                        }, {
                            enrollment: storedForUse.stored, ownerSigningPublicKey: storedForUse.ownerSigningPublicKey,
                            wrappingKey, actionId, operationId: randomUUID(), sessionId: null,
                            input: { text: 'Counted member press' }, expiresAt: Date.now() + 30_000,
                        });
                        if (!signed) throw new Error('Expected to sign the counted member press');
                        const beforeRelays = transport.mock.calls.length;
                        const beforeProvider = fetchProvider.mock.calls.length;
                        const beforeUsage = await db.usageEvent.count({ where: { teamCredentialResourceId: resourceId } });
                        const brokerWire = vi.spyOn(storage.database, 'execProtocol');
                        try {
                            const result = await post(HOME_BROKER_JOBS_PATH_V1, signed.job, memberToken);
                            expect(result.statusCode, result.body).toBe(200);
                            const homeSql = Number(/(?:^|;)sql=(\d+)(?:;|$)/u.exec(String(result.headers['x-happier-sql-stats']))?.[1]);
                            // PostgreSQL frontend messages Q (simple query) and E (execute).
                            const brokerSql = brokerWire.mock.calls.filter(([frame]) =>
                                frame[0] === 'Q'.charCodeAt(0) || frame[0] === 'E'.charCodeAt(0)).length;
                            return {
                                relays: transport.mock.calls.length - beforeRelays,
                                providerCalls: fetchProvider.mock.calls.length - beforeProvider,
                                usageEvents: await db.usageEvent.count({ where: { teamCredentialResourceId: resourceId } }) - beforeUsage,
                                homeSql, brokerSql,
                            };
                        } finally {
                            brokerWire.mockRestore();
                            signed.close();
                        }
                    };
                    const members = () => db.teamMembership.count({ where: { teamId: team.id } });
                    expect(await members()).toBe(2);
                    const smallTeam = await countPress();
                    expect(smallTeam).toMatchObject({ relays: 1, providerCalls: 1, usageEvents: 1 });
                    expect(smallTeam.homeSql).toBeGreaterThan(0);
                    expect(smallTeam.brokerSql).toBeGreaterThan(0);
                    const newMembers = await Promise.all(Array.from({ length: 17 }, makeAccount));
                    await db.teamMembership.createMany({ data: [member, ...newMembers].map(({ id: accountId }) => ({
                        teamId: team.id, accountId, role: 'member',
                    })) });
                    expect(await members()).toBe(20);
                    expect(await countPress()).toEqual(smallTeam);
                    console.info('Team press costs for 2 and 20 members', smallTeam);

                    await writePermission(member.id, original);
                    const survivingToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
                    const surviving = await prepareUse({
                        ...authority, accountId: member.id,
                        credentials: { token: survivingToken, secret: encode(member.secret) },
                    }, {
                        enrollment: original.enrollment, ownerSigningPublicKey: sharer.publicKey,
                        wrappingKey, actionId: readActionId, operationId: randomUUID(), sessionId: null,
                        input: { name: 'still shared' }, expiresAt: Date.now() + 30_000,
                    });
                    if (!surviving) throw new Error('Expected the App to sign the surviving member press');
                    try {
                        const membership = await db.teamMembership.findFirstOrThrow({ where: { accountId: otherMember.id, teamId: team.id } });
                        const heldWithdrawal = Promise.withResolvers<Response>();
                        transport.mockReturnValueOnce(heldWithdrawal.promise);
                        const removalReply = post(homeDomainActionPathForMethod('teams.members.remove', 'POST'), {
                            v: 1, teamId: team.id, membershipId: membership.id,
                        });
                        let removal: Awaited<typeof removalReply> | undefined;
                        try {
                            void removalReply.then(reply => { removal = reply; });
                            await vi.waitFor(() => expect(removal).toBeDefined());
                            expect(removal?.statusCode, removal?.body).toBe(200);
                            expect(removal?.json()).toEqual({ status: 'removed', membershipId: membership.id });
                        } finally {
                            heldWithdrawal.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
                            await removalReply;
                        }
                        const retained = await db.teamCredentialRecipientMaterial.findFirst({ where: { resourceId, recipientAccountId: otherMember.id } });
                        expect(retained).not.toBeNull();
                        const beforeRemovedPress = transport.mock.calls.length;
                        const removed = await post(HOME_BROKER_JOBS_PATH_V1, press.job, memberToken);
                        expect(removed.statusCode, removed.body).toBe(403);
                        expect(transport).toHaveBeenCalledTimes(beforeRemovedPress);
                        const survivorReply = await post(HOME_BROKER_JOBS_PATH_V1, surviving.job, survivingToken);
                        expect(survivorReply.statusCode, survivorReply.body).toBe(200);
                        expect(surviving.openResult(BrokerJobSuccessV1Schema.parse(survivorReply.json()).result)?.result).toEqual({ inspected: 'still shared' });

                        await db.teamMembership.create({ data: { teamId: team.id, accountId: otherMember.id, role: 'member' } });
                        const afterReturn = await readPreparation();
                        expect.soft(afterReturn.recipients).toContainEqual(expect.objectContaining({
                            accountId: otherMember.id, previous: null, storedSourceVersion: null,
                        }));
                        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId, recipientAccountId: otherMember.id } })).toBe(0);
                        expect(await livePermissions()).toEqual([]);
                        const afterEnding = await admit(await signForMember(otherMember.id, intruder.publicKey));
                        expect.soft(afterEnding.statusCode).toBe(403);
                        expect.soft(afterEnding.json()).toMatchObject({
                            errorCode: 'broker_signer_unavailable', details: { previousPermission: other.ref },
                        });
                        const returned = await signForMember(otherMember.id, otherMember.publicKey);
                        await expectEnrolled(returned);
                        await writePermission(otherMember.id, returned);
                        expect(await livePermissions()).toEqual([returned.ref.permissionId]);
                        const returnedMembership = await db.teamMembership.findFirstOrThrow({
                            where: { accountId: otherMember.id, teamId: team.id },
                        });
                        transport.mockRejectedValueOnce(new Error('Broker offline for leave'));
                        const leave = await post(homeDomainActionPathForMethod('teams.members.leave', 'POST'), {
                            v: 1, teamId: team.id,
                        }, memberToken);
                        expect(leave.statusCode, leave.body).toBe(200);
                        expect.soft(leave.json()).toEqual({
                            status: 'removed', membershipId: returnedMembership.id,
                        });
                        await readPreparation();
                        expect(await livePermissions()).toEqual([]);
                        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId, recipientAccountId: member.id } })).toBe(1);

                        expect(await mutateQualifiedConnectedServiceCredential({
                            accountId: sharer.id, ref: account, authenticationModeId: 'token',
                            expectedCredentialRevision: identity.credentialRevision, expectedConfigurationRevision: null,
                            content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                                kind: 'connected_service_credential', material: { type: 'legacy', secret: sharer.secret },
                                payload: { entryDigest: reconnected.entryDigest }, randomBytes,
                            }) },
                            metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' }, directExportContract: null,
                        })).toMatchObject({ status: 'written' });
                        const renewedIdentity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, {
                            accountId: sharer.id, ref: account,
                        }));
                        expect(renewedIdentity?.incarnation).toBe(identity.incarnation);
                        expect(renewedIdentity?.credentialRevision).not.toBe(identity.credentialRevision);
                        const afterReconnect = await get(`${materialUrl}?view=broker-permission`, survivingToken);
                        expect.soft(afterReconnect.statusCode, afterReconnect.body).toBe(200);
                        const renewedPress = await prepareUse({
                            ...authority, accountId: member.id,
                            credentials: { token: survivingToken, secret: encode(member.secret) },
                        }, {
                            enrollment: original.enrollment, ownerSigningPublicKey: sharer.publicKey,
                            wrappingKey, actionId: readActionId, operationId: randomUUID(), sessionId: null,
                            input: { name: 'standing permission after reconnect' }, expiresAt: Date.now() + 30_000,
                        });
                        if (!renewedPress) throw new Error('Expected the App to use the standing permission');
                        try {
                            const reply = await post(HOME_BROKER_JOBS_PATH_V1, renewedPress.job, survivingToken);
                            expect.soft(reply.statusCode, reply.body).toBe(200);
                            if (reply.statusCode === 200) {
                                expect(renewedPress.openResult(BrokerJobSuccessV1Schema.parse(reply.json()).result)?.result)
                                    .toEqual({ inspected: 'standing permission after reconnect' });
                            }
                        } finally { renewedPress.close(); }
                    } finally { surviving.close(); }

                    await db.account.update({ where: { id: member.id }, data: { pqSigningPublicKey: Buffer.from(replacementKey) } });
                    expect.soft(await catalog(survivingToken)).toMatchObject({
                        readiness: { kind: 'source_unavailable', reason: 'share_again_required' },
                        connectedServiceSelections: [],
                    });
                    await expectEnrolled(explicit);
                    expect.soft(await livePermissions(resourceId, member.id)).toEqual([explicit.ref.permissionId]);
                    expect.soft(await livePermissions(predecessorShareId, member.id)).toEqual([]);
                    const resharedB = await signForMember(member.id, encode(replacementKey), undefined, reconnected, predecessorShareId);
                    await expectEnrolled(resharedB);
                    expect.soft(await livePermissions(predecessorShareId, member.id)).toEqual([resharedB.ref.permissionId]);
                    await writePermission(member.id, explicit);
                    expect.soft(await catalog(survivingToken)).toMatchObject({
                        readiness: { kind: 'available' },
                        connectedServiceSelections: [{ source: 'team_resource', resourceId, deliveryMode: 'brokered' }],
                    });
                    expect.soft((await post(HOME_BROKER_JOBS_PATH_V1, surviving.job, survivingToken)).statusCode).toBe(403);
                    const replacementPress = await prepareUse({
                        ...authority, accountId: member.id,
                        credentials: { token: survivingToken, secret: encode(replacementSecret) },
                    }, {
                        enrollment: explicit.enrollment, ownerSigningPublicKey: sharer.publicKey,
                        wrappingKey, actionId: readActionId, operationId: randomUUID(), sessionId: null,
                        input: { name: 'shared after reconnect' }, expiresAt: Date.now() + 30_000,
                    });
                    if (!replacementPress) throw new Error('Expected the App to sign the replacement member press');
                    try {
                        const reply = await post(HOME_BROKER_JOBS_PATH_V1, replacementPress.job, survivingToken);
                        expect(reply.statusCode, reply.body).toBe(200);
                        expect(replacementPress.openResult(BrokerJobSuccessV1Schema.parse(reply.json()).result)?.result)
                            .toEqual({ inspected: 'shared after reconnect' });
                    } finally { replacementPress.close(); }
                    const deleteUrl = homeDomainActionPathForMethod('teams.credentials.delete', 'POST');
                    const { revision: expectedRevision } = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resourceId } });
                    const deleteShare = () => post(deleteUrl, { resourceId, expectedRevision });
                    transport.mockRejectedValueOnce(new Error('Broker offline'));
                    const offline = await deleteShare();
                    expect(offline.json()).toMatchObject({ error: 'broker_unavailable' });
                    expect(await db.teamCredentialResource.findUnique({ where: { id: resourceId } }))
                        .toMatchObject({ enabled: false });
                    expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId } })).toBe(1);
                    const relaysDuringOutage = transport.mock.calls.length;
                    const duringOutage = await post(HOME_BROKER_JOBS_PATH_V1, press.job, memberToken);
                    expect(duringOutage.statusCode, duringOutage.body).toBe(403);
                    expect(transport).toHaveBeenCalledTimes(relaysDuringOutage);
                    // Simulate restoring the Broker from a snapshot taken before this permission.
                    await storage.database.query(
                        "DELETE FROM broker_credential_binding WHERE resource_id IN ($1, $2) AND target->>'kind' = 'permission'",
                        [`permission:${explicit.ref.permissionId}`, `permission:${resharedB.ref.permissionId}`],
                    );
                    const ended = await deleteShare();
                    expect(ended.statusCode, ended.body).toBe(200);
                    expect(transport.mock.calls.length).toBe(relaysDuringOutage + 1);
                    expect(await db.teamCredentialResource.findUnique({ where: { id: resourceId } })).toBeNull();
                    expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId } })).toBe(0);
                    const refused = await post(HOME_BROKER_JOBS_PATH_V1, press.job, memberToken);
                    expect(refused.statusCode, refused.body).toBe(403);
                    expect(fetchProvider).toHaveBeenCalledTimes(3);

                    const group = await db.teamGroup.create({
                        data: { teamId: team.id, name: storedPlainPrivateLabel('Credential group') },
                    });
                    const provider = await db.identityProviderInstance.create({
                        data: { ownerTeamId: team.id, kind: 'workos_sso', displayName: 'Group test', config: { v: 1 } },
                    });
                    const connection = await db.teamIdentityConnection.create({
                        data: { teamId: team.id, providerInstanceId: provider.id, externalReference: { v: 1 }, settings: { v: 1 } },
                    });
                    const binding = await db.teamExternalGroupBinding.create({
                        data: { teamId: team.id, teamGroupId: group.id, teamIdentityConnectionId: connection.id,
                            externalGroupId: randomUUID(), bindingMode: 'native_target' },
                    });
                    const membership = await db.teamMembership.findFirstOrThrow({
                        where: { accountId: member.id, teamId: team.id },
                    });
                    const changeContribution = (contribution: TeamGroupContribution, desired: 'present' | 'absent') =>
                        inTx(tx => applyTeamGroupContributionInTx(tx, {
                            teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id,
                            contribution, desired, historyAccess: 'from_membership',
                        }));
                    const native = { kind: 'native' } as const;
                    const external = { kind: 'external', externalGroupBindingId: binding.id } as const;
                    expect((await changeContribution(native, 'present')).outcome).toBe('added');
                    expect((await changeContribution(external, 'present')).outcome).toBe('contribution_added');
                    const groupShare = await db.teamCredentialResource.create({
                        data: {
                            teamId: team.id, custodianAccountId: sharer.id,
                            displayName: storedPlainPrivateLabel('Group credential'), disclosureCeiling: 'brokered_only',
                            sourceBindingJson: JSON.stringify(source), sessionUsePolicy: 'personal_allowed',
                            groupGrants: { create: { teamGroupId: group.id, deliveryMode: 'brokered' } },
                        },
                    });
                    const groupMaterial = teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId: groupShare.id });
                    const groupPermissionRead = () => get(`${groupMaterial}?view=broker-permission`, survivingToken);
                    const enrollGroupRecipient = async (replaces?: typeof predecessor.ref) => {
                        const signed = await signForMember(member.id, encode(replacementKey), replaces, reconnected, groupShare.id);
                        await expectEnrolled(signed);
                        await writePermission(member.id, signed, groupMaterial);
                        return signed.ref.permissionId;
                    };
                    // The restored Broker remembers K1. The next explicit Share replaces its retained pin.
                    const beforeGroupRemoval = await enrollGroupRecipient(predecessor.ref);
                    expect(await changeContribution(native, 'absent')).toEqual({ outcome: 'contribution_removed', membershipRetained: true });
                    expect((await groupPermissionRead()).statusCode).toBe(200);
                    expect(await livePermissions(groupShare.id, member.id)).toEqual([beforeGroupRemoval]);

                    expect(await changeContribution(external, 'absent')).toEqual({ outcome: 'removed', membershipRetained: false });
                    expect((await groupPermissionRead()).statusCode).toBe(404);
                    await readPreparation(groupMaterial);
                    expect.soft(await livePermissions(groupShare.id, member.id)).toEqual([]);

                    expect((await changeContribution(native, 'present')).outcome).toBe('added');
                    expect.soft((await groupPermissionRead()).statusCode).toBe(404);
                    const afterGroupReturn = await enrollGroupRecipient();
                    expect(afterGroupReturn).not.toBe(beforeGroupRemoval);
                    expect((await groupPermissionRead()).statusCode).toBe(200);
                    expect(await livePermissions(groupShare.id, member.id)).toEqual([afterGroupReturn]);

                    const archivedGroup = await inTx(tx => archiveTeamGroupForActorInTx(tx, {
                        teamId: team.id, actorAccountId: sharer.id, groupId: group.id,
                    }));
                    expect(archivedGroup.ok).toBe(true);
                    expect((await groupPermissionRead()).statusCode).toBe(404);
                    await readPreparation(groupMaterial);
                    expect.soft(await livePermissions(groupShare.id, member.id)).toEqual([]);

                    const departingShare = await db.teamCredentialResource.create({ data: {
                        teamId: team.id, custodianAccountId: sharer.id,
                        displayName: storedPlainPrivateLabel('Credential offered by departing administrator'),
                        disclosureCeiling: 'brokered_only', sourceBindingJson: JSON.stringify(source),
                        allMembersDeliveryMode: 'brokered', sessionUsePolicy: 'personal_allowed',
                    } });
                    const closedPermission = await signForMember(
                        member.id, encode(replacementKey), undefined, reconnected, departingShare.id,
                    );
                    await expectEnrolled(closedPermission);
                    const closedMaterial = teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId: departingShare.id });
                    await writePermission(member.id, closedPermission, closedMaterial);
                    const archive = () => inTx(tx => archiveTeamInTx(tx, { teamId: team.id, actorAccountId: sharer.id }));
                    transport.mockRejectedValueOnce(new Error('Broker offline as Team closes'));
                    expect((await archive()).ok).toBe(true);
                    expect(await livePermissions(departingShare.id, member.id)).toEqual([closedPermission.ref.permissionId]);
                    expect((await get(`${closedMaterial}?view=broker-permission`, survivingToken)).statusCode).toBe(404);
                    expect((await archive()).ok).toBe(true);
                    await vi.waitFor(async () => {
                        expect(await livePermissions(departingShare.id, member.id)).toEqual([]);
                        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: departingShare.id } })).toBe(0);
                    });
                    expect((await inTx(tx => restoreTeamInTx(tx, { teamId: team.id, actorAccountId: sharer.id }))).ok).toBe(true);
                    // An open-Team preparation also gives a RED build a way to finish the surrounding fixture.
                    await readPreparation(closedMaterial);

                    const departingPermission = await signForMember(
                        member.id, encode(replacementKey), undefined, reconnected, departingShare.id,
                    );
                    await expectEnrolled(departingPermission);
                    await writePermission(member.id, departingPermission, teamCredentialDirectMaterialPathV1({
                        teamId: team.id, resourceId: departingShare.id,
                    }));
                    expect(await livePermissions(departingShare.id, member.id)).toEqual([departingPermission.ref.permissionId]);
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: intruder.id, role: 'owner' } });
                    const departingMembership = await db.teamMembership.findFirstOrThrow({
                        where: { teamId: team.id, accountId: sharer.id },
                    });
                    const administratorToken = await createAccountTokenForTests(intruder.id, { kind: 'account', authority: 'present_user' });
                    const departure = await post(homeDomainActionPathForMethod('teams.members.remove', 'POST'), {
                        v: 1, teamId: team.id, membershipId: departingMembership.id,
                    }, administratorToken);
                    expect(departure.statusCode, departure.body).toBe(200);
                    expect(departure.json()).toEqual({ status: 'removed', membershipId: departingMembership.id });
                    expect((await get(`${closedMaterial}?view=broker-permission`, survivingToken)).statusCode).toBe(404);
                    await vi.waitFor(async () => {
                        expect(await livePermissions(departingShare.id, member.id)).toEqual([]);
                        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: departingShare.id } })).toBe(0);
                    });

                    const administratorAuthority = {
                        ...authority, accountId: intruder.id,
                        credentials: { token: administratorToken, secret: encode(intruder.secret) },
                    };
                    const takeover = await prepareInstalledBrokerEntry(administratorAuthority, {
                        brokerId, wrappingKey, entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token',
                            destination: null, settings: {}, ref: account,
                        },
                        secret: { credentialValues: { apiKey: 'fresh-administrator-key' }, configurationValues: {} },
                    });
                    if (!takeover) throw new Error('Expected the new administrator to sign its own connection');
                    const takeoverResponse = await post(HOME_BROKER_ENTRIES_PATH_V1, takeover.enrollment, administratorToken);
                    expect(takeoverResponse.statusCode, takeoverResponse.body).toBe(201);
                    expect(takeover.entryDigest).not.toBe(reconnected.entryDigest);
                    expect(await livePermissions(departingShare.id, member.id)).toEqual([]);

                    expect(await mutateQualifiedConnectedServiceCredential({
                        accountId: intruder.id, ref: account, authenticationModeId: 'token', expectedCredentialRevision: null,
                        content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            kind: 'connected_service_credential', material: { type: 'legacy', secret: intruder.secret },
                            payload: { entryDigest: takeover.entryDigest }, randomBytes,
                        }) },
                        metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' }, directExportContract: null,
                    })).toMatchObject({ status: 'written' });
                    const encryptedIdentity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, {
                        accountId: intruder.id, ref: account,
                    }));
                    if (!encryptedIdentity) throw new Error('Expected the encrypted Home credential source');
                    const plain = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: plain.id, role: 'owner' } });
                    const plainToken = await createAccountTokenForTests(plain.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                    const plainAuthority = {
                        homeId, accountId: plain.id, encryptionMode: 'plain' as const, isCurrent: () => true,
                        credentials: { token: plainToken },
                    };
                    const plainEntry = await prepareInstalledBrokerEntry(plainAuthority, {
                        brokerId, wrappingKey,
                        entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                            ref: account,
                        },
                        secret: { credentialValues: { apiKey: 'plain-sharer-fixture' }, configurationValues: {} },
                    });
                    if (!plainEntry) throw new Error('Expected the App to sign the Plain credential');
                    const plainConnection = await post(HOME_BROKER_ENTRIES_PATH_V1, plainEntry.enrollment, plainToken);
                    expect(plainConnection.statusCode, plainConnection.body).toBe(201);
                    expect(await mutateQualifiedConnectedServiceCredential({
                        accountId: plain.id, ref: account, authenticationModeId: 'token', expectedCredentialRevision: null,
                        content: { t: 'plain', v: { v: 1, entryDigest: plainEntry.entryDigest, signedEntry: plainEntry.signedEntry } },
                        metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' }, directExportContract: null,
                    })).toMatchObject({ status: 'written' });
                    const plainIdentity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, {
                        accountId: plain.id, ref: account,
                    }));
                    if (!plainIdentity) throw new Error('Expected the Plain Home credential source');
                    const plainOffer = await db.teamCredentialResource.create({ data: {
                        teamId: team.id, custodianAccountId: plain.id,
                        displayName: storedPlainPrivateLabel('Plain installed connection'),
                        disclosureCeiling: 'brokered_only',
                        sourceBindingJson: JSON.stringify({ ...source, credentialIncarnation: plainIdentity.incarnation }),
                        allMembersDeliveryMode: 'brokered', sessionUsePolicy: 'personal_allowed',
                    } });
                    const plainMaterial = teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId: plainOffer.id });
                    const appUrl = 'https://home.example.test';
                    const appRequests: string[] = [];
                    const plainAppTransport = {
                        accountId: plain.id, serverId: homeId, serverIdentityId: homeId, endpointUrl: appUrl,
                        credentials: plainAuthority.credentials,
                        accountLifetime: { scope: { accountId: plain.id, serverId: homeId }, isCurrent: () => true,
                            onRetire: () => ({ dispose() {} }) },
                        invocationSignal: undefined,
                        assertCurrent() {},
                        async resolveAccountEncryption() { return { accountMode: 'plain' as const, encryption: null }; },
                        async request(path, init) {
                            appRequests.push(path);
                            const headers = new Headers(init?.headers);
                            headers.set('authorization', `Bearer ${plainToken}`);
                            const response = await homeApi.inject({
                                method: (init?.method ?? 'GET') as 'GET' | 'PUT' | 'POST',
                                url: path, headers: Object.fromEntries(headers),
                                payload: typeof init?.body === 'string' ? init.body : undefined,
                            });
                            return new Response(response.body || null, { status: response.statusCode });
                        },
                    } satisfies Pick<LazyActionAccountContext, 'accountId' | 'serverId' | 'serverIdentityId' | 'endpointUrl'
                        | 'credentials' | 'accountLifetime' | 'invocationSignal' | 'assertCurrent' | 'resolveAccountEncryption' | 'request'>;
                    // The fixture supplies the installed transport and local Plain custody; the App owns Share and Use.
                    const plainApp = createUiConnectedAccountBroker(plainAppTransport as LazyActionAccountContext, undefined, {
                        v: 1, homeId, homeOrigin: appUrl, brokerId, wrappingKey, proofLifetimeMs: 55_000,
                        callbackUrl: brokerOrigin + '/oauth/callback', appCallbackUrl: appUrl + '/oauth/callback',
                    });
                    if (!plainApp) throw new Error('Expected the installed App to bind its Broker');
                    const sharePlain = { teamId: team.id, resourceId: plainOffer.id,
                        source: { ...source, credentialIncarnation: plainIdentity.incarnation } };
                    await plainApp.share({ ...sharePlain, selectedAccountIds: [member.id] });
                    const lateMember = await makeAccount();
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: lateMember.id, role: 'member' } });
                    await plainApp.reconcilePermissions();
                    const lateMemberToken = await createAccountTokenForTests(lateMember.id, { kind: 'account', authority: 'present_user' });
                    expect((await get(`${plainMaterial}?view=broker-permission`, lateMemberToken)).statusCode).toBe(404);
                    await plainApp.share({ ...sharePlain, shareAgainForAccountId: lateMember.id });
                    expect((await get(`${plainMaterial}?view=broker-permission`, lateMemberToken)).statusCode).toBe(200);
                    expect(appRequests.every(path => !path.startsWith('/v1/kv'))).toBe(true);
                    const plainPermissionRead = await get(`${plainMaterial}?view=broker-permission`, survivingToken);
                    expect(plainPermissionRead.statusCode, plainPermissionRead.body).toBe(200);
                    const plainRead = TeamCredentialBrokerPermissionReadV1Schema.parse(plainPermissionRead.json());
                    expect(plainRead.ownerSigningPublicKey).toBe(plainEntry.signedEntry.entry.ownerSigningPublicKey);
                    const plainMemberPress = await prepareUse({
                        ...authority, accountId: member.id,
                        credentials: { token: survivingToken, secret: encode(replacementSecret) },
                    }, {
                        enrollment: plainRead.stored, ownerSigningPublicKey: plainRead.ownerSigningPublicKey,
                        wrappingKey, actionId: readActionId, operationId: randomUUID(), sessionId: null, input: { name: 'Use a Plain shared credential' },
                        expiresAt: Date.now() + 30_000,
                    });
                    if (!plainMemberPress) throw new Error('Expected the member App to sign Use');
                    try {
                        const plainUse = await post(HOME_BROKER_JOBS_PATH_V1, plainMemberPress.job, survivingToken);
                        expect(plainUse.statusCode, plainUse.body).toBe(200);
                        expect(BrokerJobSuccessV1Schema.parse(plainUse.json())).toMatchObject({ ok: true });
                        expect(plainMemberPress.openResult(BrokerJobSuccessV1Schema.parse(plainUse.json()).result)?.result)
                            .toEqual({ inspected: 'Use a Plain shared credential' });
                    } finally {
                        plainMemberPress.close();
                    }

                    const plainRecipientShare = await db.teamCredentialResource.create({ data: {
                        teamId: team.id, custodianAccountId: intruder.id,
                        displayName: storedPlainPrivateLabel('Encrypted installed connection'),
                        disclosureCeiling: 'brokered_only',
                        sourceBindingJson: JSON.stringify({ ...source, credentialIncarnation: encryptedIdentity.incarnation }),
                        allMembersDeliveryMode: 'brokered', sessionUsePolicy: 'personal_allowed',
                    } });
                    const plainRecipientMaterial = teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId: plainRecipientShare.id });
                    const publish = (expectedPriorSigningPublicKey: string | null = null) =>
                        publishInstalledPlainBrokerSigner(plainAppTransport, plainAuthority, expectedPriorSigningPublicKey);
                    const readPlainRecipient = async () => {
                        const reply = await get(`${plainRecipientMaterial}?view=broker-permission-preparation`, administratorToken);
                        expect(reply.statusCode, reply.body).toBe(200);
                        const basis = TeamCredentialBrokerPermissionPreparationV1Schema.parse(reply.json());
                        return { basis, recipient: basis.recipients.find(candidate => candidate.accountId === plain.id) };
                    };
                    expect((await readPlainRecipient()).recipient).toBeUndefined();
                    const mixedTarget = { teamId: team.id, resourceId: plainRecipientShare.id };
                    expect(await plainApp.readPermission(mixedTarget)).toBeNull();
                    expect(appRequests.filter(path => path === '/v1/account/broker-signing-key')).toHaveLength(0);
                    await expect(plainApp.readPermission(mixedTarget, { publishOnInitialUse: true }))
                        .rejects.toMatchObject({ errorCode: 'broker_signer_unavailable' });
                    expect(appRequests.filter(path => path === '/v1/account/broker-signing-key')).toHaveLength(1);
                    const first = await readPlainRecipient();
                    const memberKey = plainEntry.signedEntry.entry.ownerSigningPublicKey;
                    expect(first.recipient).toMatchObject({ recipientMode: 'plain', signingPublicKey: memberKey, previous: null });

                    const deviceKey = await plainInstalledBrokerSignerKey(homeId, plain.id);
                    const firstDevice = deviceValues.get(deviceKey);
                    if (!firstDevice) throw new Error('Expected local signer custody on the first device');
                    deviceValues.delete(deviceKey);
                    expect(await plainApp.readPermission(mixedTarget)).toBeNull();
                    expect(appRequests.filter(path => path === '/v1/account/broker-signing-key')).toHaveLength(1);
                    await expect(plainApp.readPermission(mixedTarget, { publishOnInitialUse: true })).rejects.toMatchObject({
                        errorCode: 'plain_broker_signer_on_another_device', details: { recoveryAction: 'use_this_device' },
                    });
                    expect(appRequests.filter(path => path === '/v1/account/broker-signing-key')).toHaveLength(2);
                    expect((await readPlainRecipient()).recipient).toMatchObject({ signingPublicKey: memberKey, previous: null });
                    deviceValues.set(deviceKey, firstDevice);

                    const signMixed = async (signingPublicKey: string, replaces?: PermissionInput['replaces']) => {
                        const signed = await prepareInstalledBrokerPermission(administratorAuthority, {
                            brokerId, wrappingKey, entries: [takeover], replaces,
                            subject: { kind: 'person', teamId: team.id, resourceId: plainRecipientShare.id,
                                accountId: plain.id, signingPublicKey },
                        });
                        if (!signed) throw new Error('Expected the encrypted sharer App to sign the member permission');
                        return signed;
                    };
                    const enrollMixed = (signed: Awaited<ReturnType<typeof signMixed>>) =>
                        post(HOME_BROKER_PERMISSIONS_PATH_V1, signed.enrollment, administratorToken);
                    const storeMixed = async (signed: Awaited<ReturnType<typeof signMixed>>, { basis, recipient }: Awaited<ReturnType<typeof readPlainRecipient>>) => {
                        if (!recipient) throw new Error('Expected the published Plain signer in discovery');
                        const reply = await homeApi.inject({
                            method: 'PUT', url: plainRecipientMaterial, headers: { authorization: `Bearer ${administratorToken}` }, payload: { items: [{
                                recipientAccountId: plain.id, sourceMemberKey: basis.sourceMemberKey, sourceVersion: basis.sourceVersion,
                                recipientMode: recipient.recipientMode, recipientContentPublicKeyFingerprint: recipient.fingerprint,
                                stored: { t: 'broker_permission', permission: signed.enrollment.permission, signature: signed.enrollment.signature },
                                expectedResourceRevision: basis.resourceRevision, expectedStoredSourceVersion: recipient.storedSourceVersion,
                                expectedPublishedSourceVersion: null,
                            }] },
                        });
                        expect(reply.statusCode, reply.body).toBe(200);
                        expect(reply.json().results).toEqual([expect.objectContaining({ status: 'stored' })]);
                    };
                    const firstPermission = await signMixed(memberKey);
                    const firstEnrollment = await enrollMixed(firstPermission);
                    expect(firstEnrollment.statusCode, firstEnrollment.body).toBe(201);
                    await storeMixed(firstPermission, first);
                    const readMixed = async () => {
                        const reply = await get(`${plainRecipientMaterial}?view=broker-permission`, plainToken);
                        expect(reply.statusCode, reply.body).toBe(200);
                        return TeamCredentialBrokerPermissionReadV1Schema.parse(reply.json());
                    };
                    const prepareMixed = (read: Awaited<ReturnType<typeof readMixed>>, name: string) => prepareUse(plainAuthority, {
                        enrollment: read.stored, ownerSigningPublicKey: read.ownerSigningPublicKey,
                        wrappingKey, actionId: readActionId, operationId: randomUUID(), sessionId: null,
                        input: { name }, expiresAt: Date.now() + 30_000,
                    });
                    const useMixed = async (name: string) => {
                        const permission = await plainApp.readPermission({ teamId: team.id, resourceId: plainRecipientShare.id });
                        if (!permission) throw new Error('Expected the Plain member to have its enrolled permission');
                        expect(await permission.press({
                            actionId: readActionId, operationId: randomUUID(), sessionId: null, input: { name },
                        })).toEqual({ inspected: name });
                    };
                    await useMixed('Use an encrypted shared credential');

                    deviceValues.delete(deviceKey);
                    expect(await publish()).toBe('plain_broker_signer_changed');
                    expect(await publishInstalledPlainBrokerSigner(plainAppTransport, plainAuthority, { kind: 'read_current_on_confirmation' }))
                        .toBe('published');
                    const replacementDevice = deviceValues.get(deviceKey);
                    if (!replacementDevice) throw new Error('Expected local signer custody on the replacement device');
                    const changed = await readPlainRecipient();
                    const changedKey = changed.recipient?.signingPublicKey;
                    if (!changedKey) throw new Error('Expected the replacement signer in discovery');
                    expect(changedKey).not.toBe(memberKey);
                    const stillPinned = await readMixed();
                    expect(stillPinned.stored.permission.subject).toMatchObject({ signingPublicKey: memberKey });
                    await expect(prepareMixed(stillPinned, 'Use from the replacement device before Share again')).rejects.toMatchObject({
                        errorCode: 'plain_broker_signer_on_another_device', details: { recoveryAction: 'use_this_device' },
                    });
                    const withoutPredecessor = await enrollMixed(await signMixed(changedKey));
                    expect(withoutPredecessor.statusCode, withoutPredecessor.body).toBe(403);
                    expect(withoutPredecessor.json()).toMatchObject({
                        errorCode: 'broker_signer_unavailable', details: { previousPermission: firstPermission.ref },
                    });

                    deviceValues.set(deviceKey, firstDevice);
                    await useMixed('The original signer still has its permission');
                    expect((await get(`${plainMaterial}?view=broker-permission`, survivingToken)).json())
                        .toMatchObject({ ownerSigningPublicKey: memberKey });
                    deviceValues.set(deviceKey, replacementDevice);

                    const explicitReplacement = await signMixed(changedKey, firstPermission.ref);
                    const accepted = await enrollMixed(explicitReplacement);
                    expect(accepted.statusCode, accepted.body).toBe(201);
                    await storeMixed(explicitReplacement, changed);
                    await useMixed('Use from the replacement device after Share again');

                    const replacement = await prepareInstalledBrokerEntry(administratorAuthority, {
                        brokerId, wrappingKey, entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token',
                            destination: null, settings: {}, ref: account, replaces: takeover.entryDigest,
                        },
                        secret: { credentialValues: { apiKey: 'replacement-administrator-key' }, configurationValues: {} },
                    });
                    if (!replacement) throw new Error('Expected the App to sign the replacement credential');
                    const replaced = await post(HOME_BROKER_ENTRIES_PATH_V1, replacement.enrollment, administratorToken);
                    expect(replaced.statusCode, replaced.body).toBe(201);
                    expect(await mutateQualifiedConnectedServiceCredential({
                        accountId: intruder.id, ref: account, authenticationModeId: 'token',
                        expectedCredentialRevision: encryptedIdentity.credentialRevision, expectedConfigurationRevision: null,
                        content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            kind: 'connected_service_credential', material: { type: 'legacy', secret: intruder.secret },
                            payload: { entryDigest: replacement.entryDigest }, randomBytes,
                        }) },
                        metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' }, directExportContract: null,
                    })).toMatchObject({ status: 'written' });
                    expect((await readMixed()).stored.permission.permissionId).toBe(explicitReplacement.ref.permissionId);
                    await expect(useMixed('The Plain member presses Use after the owner replaces the value'))
                        .rejects.toMatchObject({ errorCode: 'broker_credential_withdrawn' });
                } finally {
                    press.close();
                }
            } finally {
                transport.mockRestore();
                await homeApi.close();
                await broker.close();
            }
        } finally {
            await storage.close();
        }
    } finally {
        await home.close();
    }
}
