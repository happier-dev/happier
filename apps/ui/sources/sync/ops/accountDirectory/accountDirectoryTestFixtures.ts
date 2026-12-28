import tweetnacl from 'tweetnacl';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountDirectoryMeResponseV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES, createHomeCredentialDestinationDigestV1, getHomeLoginAdmissionId, HomeLoginAssertionV1Schema, type HomeLoginAssertionV1, type AccountDirectoryHomeEntryV1 as WireAccountDirectoryHomeEntryV1 } from '@happier-dev/protocol/auth/accountDirectory';
import type { OpenedAccountDirectoryHomeEntryV1 as AccountDirectoryHomeEntryV1 } from '@happier-dev/protocol/auth/openedAccountDirectoryHome';
import type { AuthEntryProjectionV1 } from '@happier-dev/protocol/auth/entry';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { encodeBase64 } from '@/encryption/base64';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { readHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { sealHomeEnrollmentTokenOther } from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1 } from '@happier-dev/protocol/testing/savedSecretResourceRecipientEnvelopeFixture';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

/** Project the fixture's client-opened Home model at the Account Directory wire boundary. */
export function toAccountDirectoryHomeWire(home: AccountDirectoryHomeEntryV1): WireAccountDirectoryHomeEntryV1 {
    return {
        ...home,
        label: home.label === null ? null : { content: { t: 'plain', v: home.label }, recipientEnvelope: null },
    };
}

export async function sealDirectoryHomeTokenForTest(params: Readonly<{
    assertion: HomeLoginAssertionV1;
    approvalId?: string;
    homeAccountId: string;
    token: string;
}>) {
    const { assertion, approvalId, homeAccountId, token } = params;
    const recipient = readHomeEnrollmentTokenRecipient(assertion.clientBoxPublicKeyBase64);
    if (!recipient) throw new Error('Invalid Home login test requester key');
    const plaintext = new TextEncoder().encode(JSON.stringify({ token }));
    const envelope = recipient.profile === 'xwing-other'
        ? await sealHomeEnrollmentTokenOther({
            purpose: 'home-directory-approval',
            admission: { homeId: assertion.audienceHomeServerIdentityId, accountId: homeAccountId,
                admissionId: getHomeLoginAdmissionId(assertion, approvalId) },
            plaintext,
            maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
            recipientPublicKey: recipient.publicKey,
            randomBytes: tweetnacl.randomBytes,
        })
        : sealBoxBundle({ plaintext, recipientPublicKey: recipient.publicKey, randomBytes: tweetnacl.randomBytes });
    return {
        ...(recipient.profile === 'xwing-other' ? { homeAccountId } : {}),
        sealedHomeTokenBase64Url: encodeBase64(envelope, 'base64url'),
    };
}

export function createDirectoryHttpFixture(options: Readonly<{
    sameServiceHome?: boolean;
    /** Match a real key login's retained E2EE custody without changing the Home Account mode. */
    directoryRecoverySecret?: Uint8Array;
    freshDirectoryBinding?: Readonly<{ signingPublicKey: Uint8Array; contentPublicKey: Uint8Array }>;
}> = {}) {
    const directoryContentPublicKey = options.freshDirectoryBinding?.contentPublicKey ?? (options.directoryRecoverySecret
        ? tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(options.directoryRecoverySecret)).publicKey
        : null);
    const homeRecoverySecret = new Uint8Array(32).fill(7);
    const directoryToken = createAccountTokenForTests('account-directory');
    const endpoint = 'https://directory.test';
    const identity = 'srv_directory';
    const home = {
        v: 1, homeServerIdentityId: options.sameServiceHome ? identity : 'srv_home_b',
        canonicalServerUrl: options.sameServiceHome ? endpoint : 'https://home-b.test',
        label: 'Home B', preferred: true, createdAtMs: 1, updatedAtMs: 1,
        connectionDescriptor: { v: 1,
            homeServerIdentityId: options.sameServiceHome ? identity : 'srv_home_b',
            canonicalServerUrl: options.sameServiceHome ? endpoint : 'https://home-b.test',
            revision: 1, endpoints: [{ kind: 'https', url: options.sameServiceHome ? endpoint : 'https://home-b.test' }] },
    } satisfies AccountDirectoryHomeEntryV1;
    const capability = { version: 1 as const, homeDirectory: true, homeEnrollment: true,
        homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(43) } };
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: identity }, accountDirectory: capability,
        server: { canonicalServerUrl: endpoint },
        auth: { keyChallenge: { v2: true } },
    } });
    const service = { endpointUrl: endpoint, serverIdentityId: identity, canonicalServerUrl: endpoint,
        capability, snapshot: { status: 'ready' as const, features } };
    const state = {
        homes: [home] as AccountDirectoryHomeEntryV1[], preferredHomeServerIdentityId: home.homeServerIdentityId as string | null,
        approval: 'required' as 'required' | 'approved' | 'rejected' | 'expired',
        mode: 'plain' as 'plain' | 'e2ee',
        directoryStatus: 200, loginAssertionStatus: 200, exchangeStatus: 200, exchangeError: 'invalid_request',
        me: {
            v: 1 as const, accountId: 'account-directory', encryptionMode: 'plain' as const,
            displayName: 'Ada Lovelace' as string | null, avatar: null as string | null,
            linkedAuthenticationMethods: [{ providerId: 'github', login: 'ada' as string | null }],
        } as AccountDirectoryMeResponseV1,
        calls: [] as Array<{ endpoint: string; path: string; init?: RequestInit }>,
    };
    const directoryMode = () => directoryContentPublicKey
        ? 'e2ee'
        : options.sameServiceHome ? state.mode : state.me.encryptionMode;
    const directoryHomeWire = (entry: AccountDirectoryHomeEntryV1): WireAccountDirectoryHomeEntryV1 => {
        if (entry.label === null || options.freshDirectoryBinding) return { ...entry, label: null };
        if (!directoryContentPublicKey) return toAccountDirectoryHomeWire(entry);
        const dataKey = tweetnacl.randomBytes(32);
        return { ...entry, label: projectPrivateLabelForRecipientV1({
            recipientAccountId: state.me.accountId,
            stored: sealPrivateLabelV1({
                mode: 'e2ee', binding: { entity: 'account_directory_home', field: 'label', id: entry.homeServerIdentityId },
                value: entry.label, dataKey, randomBytes: tweetnacl.randomBytes,
                recipients: [{ accountId: state.me.accountId, envelope: sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1({
                    resourceDataKey: dataKey, recipientContentPublicKey: directoryContentPublicKey, randomBytes: tweetnacl.randomBytes,
                }) }],
            }),
        }) };
    };
    const homeAccountId = options.sameServiceHome ? 'account-directory' : 'account-home';
    const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: homeAccountId })), 'base64')}.signature`;
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    const request = async (requestEndpoint: string, path: string, init?: RequestInit): Promise<Response> => {
        state.calls.push({ endpoint: requestEndpoint, path, init });
        const currentHome = state.homes.find((entry) => entry.homeServerIdentityId === home.homeServerIdentityId) ?? home;
        if (path === '/v1/features') return json(requestEndpoint === endpoint ? {
            ...features,
            ...(options.sameServiceHome ? { homeConnectionDescriptor: currentHome.connectionDescriptor } : {}),
        } : {
            ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: currentHome.homeServerIdentityId } } }),
            homeConnectionDescriptor: currentHome.connectionDescriptor,
        });
        if (path === '/v1/auth/entry') return json({
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            actions: [{ kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed',
                origin: 'home', presentation: { displayName: 'Account key' } }],
        } satisfies AuthEntryProjectionV1);
        if (path.split('?')[0] === '/v1/account-directory/private-labels/recipient-census') return json({
            contentEncryptionMode: directoryMode(), recipients: directoryContentPublicKey ? [{
                account: { kind: 'account', accountId: state.me.accountId, name: state.me.displayName,
                    firstName: null, lastName: null, username: null, avatarUrl: state.me.avatar },
                readiness: { status: 'available', contentPublicKey: encodeBase64(directoryContentPublicKey, 'base64'),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(directoryContentPublicKey) },
                envelopeStatus: 'missing',
            }] : [],
        });
        if (path === '/v1/account-directory/homes') return json(
            state.directoryStatus === 200 ? { v: 1, homes: state.homes.map(directoryHomeWire), preferredHomeServerIdentityId: state.preferredHomeServerIdentityId }
                : { error: 'invalid_token' }, state.directoryStatus);
        if (path === '/v1/account-directory/me') return json(
            state.directoryStatus === 200 ? { ...state.me, encryptionMode: directoryMode() } : { error: 'invalid_token' }, state.directoryStatus);
        if (path.includes('/login-assertion')) {
            if (state.loginAssertionStatus !== 200) {
                return json({ error: 'invalid_token' }, state.loginAssertionStatus);
            }
            const body = JSON.parse(String(init?.body));
            return json({ v: 1, purpose: 'happier.home-login', issuerServerIdentityId: identity,
                issuerSubjectId: 'account-directory', audienceHomeServerIdentityId: currentHome.homeServerIdentityId,
                credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(currentHome.connectionDescriptor),
                clientBoxPublicKeyBase64: body.clientBoxPublicKeyBase64,
                issuedAtMs: Date.now(), expiresAtMs: Date.now() + 180_000,
                keyId: capability.homeLoginAssertion.keyId, signatureBase64Url: 'A'.repeat(86) });
        }
        if (path === '/v1/auth/home-login') {
            const body = JSON.parse(String(init?.body));
            const recipient = readHomeEnrollmentTokenRecipient(body.assertion.clientBoxPublicKeyBase64);
            if (!recipient) throw new Error('Invalid Home login test requester key');
            const protectedToken = recipient.profile === 'xwing-other';
            const account = protectedToken ? { homeAccountId } : {};
            if (state.approval === 'required') return json({ v: 1, outcome: 'approval_required', ...account,
                homeServerIdentityId: home.homeServerIdentityId, approvalId: 'approval-b', deviceLabel: null, expiresAtMs: Date.now() + 180_000 }, 202);
            if (state.approval !== 'approved') return json({ error: state.approval === 'expired' ? 'approval_expired' : 'approval_rejected' }, 403);
            const sealed = await sealDirectoryHomeTokenForTest({
                assertion: HomeLoginAssertionV1Schema.parse(body.assertion), approvalId: body.approvalId, homeAccountId, token,
            });
            return json({ v: 1, homeServerIdentityId: currentHome.homeServerIdentityId, ...sealed,
                issuedAtMs: Date.now(), expiresAtMs: Date.now() + 180_000 });
        }
        if (path === '/v1/features/authenticated') return json({
            ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: currentHome.homeServerIdentityId } } }),
            homeConnectionDescriptor: currentHome.connectionDescriptor,
        });
        if (path === '/v1/account/encryption') return json({ mode: state.mode, updatedAt: 0 });
        if (path === '/v1/account/profile') return json(AccountProfileSchema.parse({
            id: requestEndpoint === endpoint ? 'account-directory' : 'account-home',
        }));
        if (path === '/v1/account/encryption/currentness') return json(state.mode === 'plain'
            ? createPlainAccountEncryptionCurrentnessFixture()
            : AccountEncryptionCurrentnessResponseSchema.parse({ mode: state.mode, version: 1,
                signingKeyFingerprint: options.freshDirectoryBinding
                    ? computeAccountEncryptionMigrateKeyFingerprintV1(options.freshDirectoryBinding.signingPublicKey) : null,
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
                    (options.sameServiceHome ? directoryContentPublicKey : null)
                    ?? tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(homeRecoverySecret)).publicKey),
                updatedAt: 0, recipientEnvelopeReadiness: options.freshDirectoryBinding
                    ? { status: 'unavailable', reason: 'encryption_setup_required' } : { status: 'available' } }));
        if (path.includes('/finalize')) return state.exchangeStatus === 200
            ? json({ token: directoryToken }) : json({ error: state.exchangeError }, state.exchangeStatus);
        throw new Error(`Unexpected HTTP fixture request: ${requestEndpoint}${path}`);
    };
    return { service, home, state, token, directoryToken, request, homeRecoverySecret };
}
