import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { readOriginalRecoveryContentKey } from '@/auth/encryption/readOriginalRecoveryContentKey';
import { ensureRecoveryAccountPqRecipientAtHome } from '@/auth/flows/enrollCreatedAccountPq';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { withAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { prepareAccountRecoveryKeyRotation } from '@/components/settings/account/prepareAccountRecoveryKeyRotation';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken } from '@/utils/auth/parseToken';

/** Replaces an enrolled Account's recovery key through the app's own flow and signs in with the new one. */
export async function rotateAccountRecoveryKeyAndSignIn(input: Readonly<{
    serverUrl: string;
    serverId: string;
    accountId: string;
    token: string;
    recoverySecret: Uint8Array;
}>) {
    const { accountId, serverId, serverUrl } = input;
    let bearer = input.token;
    const request = (path: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (!headers.has('authorization')) headers.set('authorization', `Bearer ${bearer}`);
        if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
        return fetch(new URL(path, serverUrl), { ...init, headers });
    };
    const rotation = await prepareAccountRecoveryKeyRotation({ request, accountId, homeId: serverId, homeOrigin: serverUrl,
        currentBackup: formatRecoveryKey(input.recoverySecret), password: null });
    if (!await rotation.commit()) throw new Error('Account recovery key rotation was refused');
    const recovered = parseRecoveryKey(rotation.backup);
    if (!recovered.ok || !recovered.locator) throw new Error('Rotation omitted the tagged recovery backup');
    const { bytes: secret, locator } = recovered;
    bearer = (await authGetTokenAtEndpoint({ endpointUrl: serverUrl, serverId, serverIdentityId: serverId,
        secret, locator, expectedAccountId: accountId, requireKeyChallengeV2: true })).token;
    const legacyContentKey = await readOriginalRecoveryContentKey({ request, accountId, homeId: serverId, locator, secret, assertCurrent: () => {} });
    const credentials = withAccountE2eeCustody({ token: bearer, secret: encodeBase64(secret, 'base64url'),
        recoveryLocator: encodeBase64(locator, 'base64url'), legacyContentKey }, 'active');
    return { credentials, secret, locator };
}

export async function recoverHistoricalAccountAndOpenSession(input: Readonly<{
    endpointUrl: string;
    recoverySecret: Uint8Array;
    previousToken: string;
    sessionId: string;
}>) {
    const target = { endpointUrl: input.endpointUrl };
    const previousAccountId = parseToken(input.previousToken);
    let homeId: string | undefined;
    const authenticated = await authGetTokenAtEndpoint({
        ...target, secret: input.recoverySecret, requireExistingAccount: true, requireKeyChallengeV2: true,
        proofSuite: 'discover', onRedeemedKeyProof: proof => { homeId = proof.homeId; },
    });
    const accountId = parseToken(authenticated.token);
    if (accountId !== previousAccountId || !homeId) throw new Error('Recovery did not authenticate the retained Account at this Home');

    const request = createServerFetchAtEndpoint({ ...target, credentials: authenticated });
    const { mode, identity } = await fetchAccountEncryptionMode(authenticated, {
        request: (path, init) => request(path, init, { includeAuth: false, retry: 'none' }),
        usage: 'fresh-authority', includeIdentity: true,
    });
    if (mode !== 'e2ee' || !identity) throw new Error('Recovery did not admit the retained E2EE Account');
    await ensureRecoveryAccountPqRecipientAtHome(
        (path, init, consume) => request(path, init, { retry: 'none' }, consume),
        { homeId, accountId, recoverySecret: input.recoverySecret, signedRecipient: identity.signedXWingRecipient,
            credentialIsCurrent: async () => true },
    );

    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await (await request('/v1/account/encryption/currentness')).json());
    const response = await request(buildSessionMessagesPath({ sessionId: input.sessionId, scope: 'main' }));
    const { messages } = SessionMessagesPageV1Schema.parse(await response.json());
    const encryption = await createEncryptionFromAuthCredentials({
        token: authenticated.token, secret: encodeBase64(input.recoverySecret, 'base64url'),
    });
    await encryption.initializeSessions(new Map([[input.sessionId, null]]));
    const session = encryption.getSessionEncryption(input.sessionId);
    if (!session) throw new Error('Retained Session encryption was unavailable');
    const opened = await session.decryptMessages(messages);
    return {
        enrolledBefore: identity.signedXWingRecipient !== undefined,
        enrolledAfter: currentness.signedXWingRecipient !== undefined,
        mode: currentness.mode,
        messages: opened,
    };
}
