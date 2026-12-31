import { readAccountSignInCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { readContactedHomeAddress } from '@/auth/flows/homeAddressTrust';
import type { ResolvedHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { acceptPasswordTextV1, decodePasswordCredentialFieldV1, encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { admitReportedAccountMode } from '@happier-dev/sync-client';
import { authenticatePlainPassword, preloginEmailPassword, unlockEmailPassword } from '@/sync/api/auth/emailPassword';
import { readHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { createServerFetchAtEndpoint, type ServerFetch } from '@/sync/http/client';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { assertSameHomeAnswers } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { HappyError } from '@/utils/errors/errors';
import { probeServerFeaturesAtUrl, type ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

/** Signing in by password reads no certificate destination: a prepared endpoint carries the certificate. */
export type EmailPasswordLoginTarget = Omit<ResolvedHomeAuthenticationTarget, 'certificateTarget'> & Readonly<{
    runtimeOrigin?: string;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
}>;

export type EmailPasswordLoginInput = Readonly<{
    target: EmailPasswordLoginTarget;
    email: string;
    password: string;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    /**
     * Sign in to an account service instead of the Home: the server mints its restricted
     * Account Directory credential. Plain Accounts ask the password route for it; E2EE Accounts
     * redeem the Account Directory challenge their unlock issued, bound to the exact
     * Account it named (never creating one).
     */
    credentialTarget?: 'account_directory';
    /** The exact feature observation the caller already verified, reused by the key redeem. */
    verifiedServerFeaturesSnapshot?: ServerFeaturesSnapshot & { status: 'ready' };
}>;

export async function loginEmailPassword(input: EmailPasswordLoginInput): Promise<AuthCredentials> {
    const assertCurrent = () => {
        if (input.signal?.aborted || input.isCurrent?.() === false) {
            const error = new Error('Password authentication cancelled');
            error.name = 'AbortError';
            throw error;
        }
    };
    assertCurrent();
    const accepted = acceptPasswordTextV1(input.password);
    if (!accepted.accepted) {
        throw new HappyError('Password authentication failed', false, { kind: 'auth', code: 'authentication_failed' });
    }
    accepted.utf8.fill(0);
    const endpointRequest = createServerFetchAtEndpoint({ ...input.target, credentials: null, signal: input.signal });
    const request: ServerFetch = async (path, init, options) => {
        assertCurrent();
        // Before each step: the page can stay open for hours and deriving the key takes a while, so another
        // machine may have this address by now.
        if (!input.target.homeCarrier) {
            await assertSameHomeAnswers({
                serverUrl: input.target.canonicalServerUrl,
                runtimeOrigin: input.target.runtimeOrigin || input.target.endpointUrl,
                serverIdentityId: input.target.serverIdentityId,
                ...(input.signal ? { signal: input.signal } : {}),
            });
            assertCurrent();
        }
        const response = input.target.certificateEndpoint
            ? await endpointRequest(path, init, options, bufferResponse)
            : await endpointRequest(path, init, options);
        assertCurrent();
        return response;
    };
    const prelogin = await preloginEmailPassword(request, input.email);
    assertCurrent();
    if (prelogin.kind === 'password_sign_in') {
        // Prelogin names no Account, so the target's active custody governs admission to a readable sign-in.
        const custody = await readAccountSignInCustody({
            endpointUrl: input.target.endpointUrl,
            canonicalServerUrl: input.target.canonicalServerUrl,
            serverIdentityId: input.target.serverIdentityId,
            credentialTarget: input.credentialTarget,
        });
        admitReportedAccountMode({ reported: 'plain', custody });
        const { derivePasswordAuthenticationKey } = await import('./preparePasswordCredential');
        const authKey = await derivePasswordAuthenticationKey(input.password, prelogin.kdf, input.signal);
        assertCurrent();
        const credentials = await authenticatePlainPassword(request, {
            v: 1,
            email: input.email,
            authKey,
            ...(input.credentialTarget ? { credentialTarget: input.credentialTarget } : {}),
        });
        assertCurrent();
        return credentials;
    }

    const { derivePasswordKeys, openPasswordEnvelope, arePasswordEnvelopeKdfsEqual } = await import('./passwordEnvelope');
    assertCurrent();
    const keys = await derivePasswordKeys(input.password, prelogin.kdf, { signal: input.signal });
    let secret: Uint8Array | undefined;
    try {
        assertCurrent();
        const contactedAddress = input.credentialTarget === 'account_directory' ? null
            : readContactedHomeAddress(endpointRequest, input.target.homeCarrier);
        // Unlock issues the challenge, so observe the Home's canonical address before it does.
        const featuresSnapshot = input.verifiedServerFeaturesSnapshot ?? (contactedAddress ? await probeServerFeaturesAtUrl({
            ...input.target,
            runtimeOrigin: readHttpConditionalTransportScope(endpointRequest)?.runtimeOrigin,
            signal: input.signal,
            force: true,
        }) : undefined);
        const verifiedServerFeaturesSnapshot = featuresSnapshot?.status === 'ready' ? featuresSnapshot : undefined;
        assertCurrent();
        const unlocked = await unlockEmailPassword(request, {
            v: 1, email: input.email, authKey: encodePasswordCredentialFieldV1(keys.authKey),
            ...(input.credentialTarget ? { credentialTarget: input.credentialTarget } : {}),
        }, contactedAddress ? {
            contactedAddress,
            anchorAddress: input.target.addressAnchorUrl,
            reportedCanonicalAddress: verifiedServerFeaturesSnapshot?.features.capabilities.server.canonicalServerUrl,
        } : undefined);
        keys.authKey.fill(0);
        assertCurrent();
        if (!arePasswordEnvelopeKdfsEqual(prelogin.kdf, unlocked.envelope.kdf)) {
            throw new HappyError('Password authentication failed', false, { kind: 'auth', code: 'authentication_failed' });
        }
        const { envelope } = unlocked;
        const issuedChallenge = input.credentialTarget === 'account_directory' ? unlocked.directoryChallenge : unlocked.challenge;
        if (!issuedChallenge) {
            throw new HappyError('Password authentication failed', false, { kind: 'auth', code: 'authentication_failed' });
        }
        if (envelope.v === 2 && (envelope.accountId !== unlocked.expectedAccountId
            || envelope.homeId !== unlocked.challenge.audience.serverIdentityId
            || (input.target.serverIdentityId !== undefined && envelope.homeId !== input.target.serverIdentityId)
            || unlocked.proofSuite !== 'ml-dsa-65')) {
            throw new HappyError('Password authentication failed', false, { kind: 'auth', code: 'authentication_failed' });
        }
        const locator = envelope.v === 2 ? decodePasswordCredentialFieldV1(envelope.accountSigningPublicKey) : undefined;
        secret = await openPasswordEnvelope(envelope, keys.wrapKey);
        keys.wrapKey.fill(0);
        assertCurrent();
        const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
        assertCurrent();
        // Redeem the exact challenge the unlock boundary issued for this credential. It is the
        // only one carrying this Home's server-owned record that the password was
        // verified, so issuing a fresh one here would silently downgrade the
        // resulting credential to plain key-challenge provenance.
        // An addressless answer still needs the existing post-issue canonical address check.
        const redeemFeaturesSnapshot = issuedChallenge.audience.origin === null
            ? input.verifiedServerFeaturesSnapshot : verifiedServerFeaturesSnapshot;
        const authenticated = await authGetTokenAtEndpoint({
            ...input.target,
            signal: input.signal,
            isCurrent: input.isCurrent,
            secret,
            locator,
            expectedAccountId: unlocked.expectedAccountId,
            issuedChallenge,
            ...(unlocked.proofSuite ? { proofSuite: unlocked.proofSuite } : {}),
            ...(redeemFeaturesSnapshot ? { verifiedServerFeaturesSnapshot: redeemFeaturesSnapshot } : {}),
            ...(input.credentialTarget === 'account_directory'
                ? { credentialTarget: 'account_directory' as const, requireExistingAccount: true as const }
                : {}),
        });
        assertCurrent();
        if (envelope.v === 2 && locator) {
            // History uses the Home credential minted from this exact password unlock.
            const homeCredentials = input.credentialTarget === 'account_directory'
                ? await authGetTokenAtEndpoint({
                    ...input.target, secret, locator,
                    issuedChallenge: unlocked.challenge,
                    expectedAccountId: unlocked.expectedAccountId,
                    signal: input.signal,
                    isCurrent: input.isCurrent,
                })
                : authenticated;
            const { readOriginalRecoveryContentKey } = await import('@/auth/encryption/readOriginalRecoveryContentKey');
            assertCurrent();
            const legacyContentKey = await readOriginalRecoveryContentKey({
                request: createServerFetchAtEndpoint({
                    ...input.target, credentials: homeCredentials, signal: input.signal,
                }),
                homeId: envelope.homeId, accountId: envelope.accountId, locator, secret, assertCurrent,
            });
            return { token: authenticated.token, secret: encodePasswordCredentialFieldV1(secret),
                recoveryLocator: envelope.accountSigningPublicKey, legacyContentKey };
        }
        return { token: authenticated.token, secret: encodePasswordCredentialFieldV1(secret) };
    } finally {
        keys.authKey.fill(0);
        keys.wrapKey.fill(0);
        secret?.fill(0);
    }
}
