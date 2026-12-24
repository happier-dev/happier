import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { SessionLentAccountsResponseV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readRestrictedSpawnConnectedServiceSelectionV1, verifyRestrictedSpawnSessionRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import type { SessionOwnerMetadataProjection } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveScopedSessionCryptoContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { lendConnectedAccountsInContext } from './lendConnectedAccounts';

type StoppedSession = Readonly<{ sessionId: string; encryptionMode?: 'plain' | 'e2ee';
    /** What this person's own device sealed about the Session when it started. */
    start?: SessionOwnerMetadataProjection | null }>;

async function renew(account: LazyActionAccountContext, { sessionId, start }: StoppedSession, signal?: AbortSignal): Promise<void> {
    if (start?.ownerMetadataEnvelope.t !== 'encrypted' || start.ownerMetadata.sessionId !== sessionId) return;
    const named = readRestrictedSpawnConnectedServiceSelectionV1({ binding: { sessionCredentialGrants: true },
        connectedServices: start.ownerMetadata.connectedServices?.connectedServices });
    if (!named?.length) return;
    const { serverIdentityId: homeId, accountId, serverId, credentials } = account;
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/machine-secret-grants`;
    const answer = await account.request(`${path}/lent`, { method: 'GET', signal });
    if (!answer.ok || !homeId) return;
    const { lent } = SessionLentAccountsResponseV1Schema.parse(await answer.json());
    const target = lent?.subjects[0];
    if (!lent || !target || target.machineId !== start.ownerMetadata.workspace?.machineId) return;
    const accounts = lent.subjects.flatMap(({ credential }) => credential.kind === 'connectedService'
        && named.some(own => sameQualifiedConnectedAccountRef(own.credential, credential))
        ? [{ service: credential.service, accountId: credential.accountId }] : []);
    if (accounts.length === 0) return;
    const { machineId, installationId } = target;
    const recipient = await verifyRestrictedSpawnSessionRecipientV1({ installation: lent.installation, binding: { actionId: 'session.spawn_new',
        accountEncryptionMode: 'e2ee', accountId, custodianAccountId: lent.custodianAccountId, serverIdentityId: homeId, machineId, installationId } });
    if (!recipient) return;
    const { encryption } = await account.resolveAccountEncryption(signal);
    if (!encryption) return;
    const { sessionDataKey } = await resolveScopedSessionCryptoContext({ sessionId, serverId, serverUrl: account.endpointUrl, token: credentials.token,
        credentials, readTransport: account.readTransport, signal, decryptEncryptionKey: async (value, scope) =>
            readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG
                ? await encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal }) : null });
    if (!sessionDataKey) return;
    const { sealMachineSessionSecretGrantV1 } = await import('@happier-dev/protocol/deployments/machineSessionSecretGrantV1');
    const grants = [];
    for (const { account: lentAccount, result } of await lendConnectedAccountsInContext(account, accounts, signal)) {
        if (!result.ok) continue;
        grants.push(await sealMachineSessionSecretGrantV1({ sessionCipher: createSessionDataKeyCipher(sessionDataKey), issuer: { homeId, accountId }, content: result.content,
            subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'connectedService', ...lentAccount } },
            installationXWingPublicKey: decodeBase64(recipient.expected.installationXWingPk, 'base64url'), randomBytes: getRandomBytes }));
    }
    if (grants.length === 0) return;
    account.assertCurrent();
    await account.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ operation: 'set', sessionId, machineId, installationId, grants }) });
}

/**
 * A Session on another person's Machine has this person's AI accounts only for as long as their sign-ins last. Before
 * its next start this device reads the accounts it lent at the first one again and seals them for the Session anew.
 * The start itself says what is missing, so a renewal that fails doesn't hold it up.
 */
export async function renewLentConnectedAccountsInContext(account: LazyActionAccountContext, session: StoppedSession, signal?: AbortSignal): Promise<void> {
    if (session.encryptionMode !== 'e2ee' || account.credentialAuthorityKind !== 'account') return;
    try {
        await withActionAccountRequestSignal(account, signal, ended => renew(account, session, ended));
    } catch {
        throwIfAborted(signal);
        account.assertCurrent();
    }
}
