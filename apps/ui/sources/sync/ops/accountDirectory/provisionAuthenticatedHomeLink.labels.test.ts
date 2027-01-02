import { afterEach, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { AccountDirectoryHomeEntryV1Schema, AccountDirectoryHomePutRequestV1Schema, AccountDirectoryHomesResponseV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { digestAccountDirectoryCredentialToken, TokenStorage } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { AccountDirectorySession } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { adoptHomeProfile, readServerProfileHomeName } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createDirectoryHttpFixture } from './accountDirectoryTestFixtures';
import { completeAccountServicePostAuth } from './completeAccountServicePostAuth';

const homesPath = '/v1/account-directory/homes';

async function setupLink({
    serviceHome = false, sealed = false, nameless = false, chosenName,
}: { serviceHome?: boolean; sealed?: boolean; nameless?: boolean; chosenName?: string }) {
    const recoverySecret = new Uint8Array(32).fill(71);
    const fixture = createDirectoryHttpFixture({
        sameServiceHome: serviceHome,
        ...(sealed ? { directoryRecoverySecret: recoverySecret } : {}),
    });
    const { home, service, directoryToken } = fixture;
    const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
    const accountId = fixture.state.me.accountId;
    const published = AccountDirectoryHomesResponseV1Schema.parse(
        await (await fixture.request(target.endpoint, homesPath)).json(),
    );
    let row = AccountDirectoryHomeEntryV1Schema.parse(published.homes[0]);
    if (nameless) row = { ...row, label: null };
    const initialLabel = row.label;
    const stats = { listings: 0, nameWrites: 0, homeLinks: 0 };
    const legacySecret = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
    const facts = { homeId: service.serverIdentityId, accountId, ed25519Pk, predecessorInstallations: [] };
    const proof: { enrollment?: AccountPqEnrollmentV1 } = {};
    if (sealed) {
        await enrollAccountFromRecoverySecretV1({
            ...facts, recoverySecret, randomBytes: tweetnacl.randomBytes, credentialIsCurrent: async () => true,
            mutate: async request => {
                if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
                const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
                proof.enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
                return { status: 'enrolled', enrollment: proof.enrollment };
            },
        });
    }
    const openSession = async (receiveLegacyKey: boolean) => {
        // The current key can seal a replacement. Only the retained key can open the saved label.
        const key = tweetnacl.box.keyPair.fromSecretKey(receiveLegacyKey ? legacySecret : new Uint8Array(32).fill(72));
        expect(await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: directoryToken }, sealed ? {
            retainedContentKey: {
                machineKey: encodeBase64(key.secretKey, 'base64'), publicKey: encodeBase64(key.publicKey, 'base64'),
                contentRoot: encodeBase64(deriveAccountContentRootV2(recoverySecret), 'base64'),
            },
        } : undefined)).toBe(true);
        return new AccountDirectorySession(target, { capability: service.capability });
    };
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === homesPath) {
            stats.listings++;
            return Response.json({ ...published, homes: [row] });
        }
        if (url.pathname === `${homesPath}/${home.homeServerIdentityId}` && init?.method === 'PUT') {
            stats.nameWrites++;
            const body = AccountDirectoryHomePutRequestV1Schema.parse(JSON.parse(String(init.body)));
            row = { ...row, connectionDescriptor: body.connectionDescriptor,
                label: projectPrivateLabelForRecipientV1({ stored: body.label, recipientAccountId: accountId }) };
            return Response.json(row);
        }
        if (url.pathname + url.search === ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH && sealed) {
            return Response.json({
                contentEncryptionMode: 'e2ee', recipients: [{
                    account: { kind: 'account', accountId, name: null, firstName: null, lastName: null, username: null, avatarUrl: null },
                    readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
                    envelopeStatus: 'missing', signedXWingRecipient: proof.enrollment, recipientEd25519Pk: ed25519Pk,
                }],
            });
        }
        if (url.pathname === `/v1/account/directory-links/${service.serverIdentityId}` && init?.method === 'PUT') {
            stats.homeLinks++;
            return Response.json({ v: 1, issuerServerIdentityId: service.serverIdentityId, issuerSubjectId: accountId,
                issuerSigningKeyId: service.capability.homeLoginAssertion.keyId,
                issuerSigningPublicKeyBase64Url: service.capability.homeLoginAssertion.publicKeyBase64Url });
        }
        if (url.pathname === '/v1/auth/ping') return Response.json({});
        return fixture.request(url.origin, `${url.pathname}${url.search}`, init);
    });
    const profile = await adoptHomeProfile({ descriptor: home.connectionDescriptor, source: 'qr', suggestedName: chosenName });
    expect(readServerProfileHomeName(profile)).toBe(chosenName ?? null);
    // A service-created first Home already has Home trust from sign-up.
    const token = serviceHome ? 'header.eyJzdWIiOiJob21lLXN1YmplY3QifQ.signature' : fixture.token;
    await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: home.homeServerIdentityId }, { token });
    const credentialTokenDigest = await digestAccountDirectoryCredentialToken(directoryToken);
    return {
        home, stats, openSession, initialProfileName: profile.name, initialLabel, getRow: () => row,
        link: (session: AccountDirectorySession) => completeAccountServicePostAuth({
            service, session, credentialTokenDigest, intent: { kind: 'link', homeServerIdentityId: home.homeServerIdentityId },
        }),
    };
}

afterEach(resetRuntimeFetch);

it.each([true, false])('keeps the saved label byte-for-byte on Link with an unreadable label (service Home: %s)', async (serviceHome) => {
    const { home, link, stats, openSession, initialLabel, getRow } = await setupLink({ serviceHome, sealed: true });
    const cold = await openSession(false);
    expect(await link(cold)).toEqual({ kind: 'home_linked', homeServerIdentityId: home.homeServerIdentityId });
    expect.soft(stats).toEqual({ listings: 2, nameWrites: 0, homeLinks: serviceHome ? 0 : 1 });
    expect.soft(JSON.stringify(getRow().label) === JSON.stringify(initialLabel)).toBe(true);

    const warm = await openSession(true);
    expect(await link(warm)).toEqual({ kind: 'home_linked', homeServerIdentityId: home.homeServerIdentityId });
    expect(warm.snapshot.homes).toMatchObject([{ homeServerIdentityId: home.homeServerIdentityId, label: home.label }]);
});

it.each([
    { serviceHome: true, nameless: true, chosenName: undefined },
    { serviceHome: false, nameless: false, chosenName: undefined },
    { serviceHome: false, nameless: false, chosenName: 'Name chosen on this device' },
])('links with the chosen local name, listed name or initial address ($serviceHome, $nameless, $chosenName)', async (options) => {
    const { home, link, openSession, getRow, stats, initialProfileName } = await setupLink(options);
    const session = await openSession(false);
    await session.refresh();
    const before = stats.listings;
    expect(await link(session)).toEqual({ kind: 'home_linked', homeServerIdentityId: home.homeServerIdentityId });
    const label = options.chosenName ?? (options.nameless ? initialProfileName : home.label);
    expect(getRow().label).toEqual({ content: { t: 'plain', v: label }, recipientEnvelope: null });
    expect(stats.listings - before).toBe(2);
});
