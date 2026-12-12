import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { ensureRecoveryAccountPqRecipientAtHome } from '@/auth/flows/enrollCreatedAccountPq';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken } from '@/utils/auth/parseToken';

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
