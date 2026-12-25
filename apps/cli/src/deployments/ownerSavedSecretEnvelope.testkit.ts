import { randomBytes } from 'node:crypto';
import { requireAccountSealCurrentnessProofV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { requireOwnAccountSealRecipient } from '@/api/encryption/resourceDataKey';
import { readS0ControllerCredentials } from './deploymentDaemonIngress.composed.testkit';

/** The owner's copy of a new Saved Secret's key, sealed as the App does: to the key the Home proves is theirs. */
export async function sealOwnerSavedSecretEnvelope(home: Parameters<typeof readS0ControllerCredentials>[0]
    & Readonly<{ baseUrl: string; serverId: string; accountId: string }>, resourceDataKey: Uint8Array) {
    const credentials = readS0ControllerCredentials(home);
    const currentness = await runWithServerHttpBaseUrl(home.baseUrl, () => fetchAccountEncryptionCurrentness({ token: credentials.token }));
    const recipient = await requireOwnAccountSealRecipient({ credentials, homeId: home.serverId, accountId: home.accountId,
        signedXWingRecipient: requireAccountSealCurrentnessProofV1(currentness) });
    return await sealAccountRecipientDataKey({ recipient, purpose: 'saved-secret', dataKey: resourceDataKey, randomBytes });
}
