import type { AccountEnvelopeRepairCandidatesV1 } from '@happier-dev/protocol/account/profile';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { log } from '@/log';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Encryption } from '@/sync/encryption/encryption';
import { prepareOwedArtifactRecipientKeys, type ArtifactDataKeyCache } from '@/sync/engine/artifacts/syncArtifacts';
import { createServerFetchForActiveServer } from '@/sync/http/client';

/** Each resource owner admits and repairs only the recipients its owed census names. */
export async function repairTeamResourceEnvelopes(params: Readonly<{
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    encryption: Encryption;
    isCurrent: () => boolean;
    artifactDataKeys: ArtifactDataKeyCache;
    candidates?: Omit<AccountEnvelopeRepairCandidatesV1, 'teamLabels'>;
}>): Promise<void> {
    const { scope, credentials, encryption, isCurrent, artifactDataKeys, candidates } = params;
    if (!isCurrent()) return;
    await Promise.all([
        (async () => {
            if (candidates?.savedSecrets === false) return;
            const { repairCustodiedSavedSecretResourceEnvelopesBestEffort } = await import('../settings/savedSecretResourceOperations');
            if (!isCurrent()) return;
            await repairCustodiedSavedSecretResourceEnvelopesBestEffort({
                scope, decryptDataKeyEnvelope: encryptedDataKey => encryption.decryptEncryptionKey(encryptedDataKey, scope),
            }).catch((error: unknown) => log.log(`Saved Secret envelope repair deferred: ${error instanceof Error ? error.message : 'unavailable'}`));
        })(),
        (async () => {
            if (candidates?.tasks === false) return;
            const { prepareOwedTaskKeys } = await import('@/sync/domains/todos/taskResourceTransport');
            if (!isCurrent()) return;
            await prepareOwedTaskKeys({ credentials, accountId: scope.accountId, serverId: scope.serverId, isCurrent })
                .catch((error: unknown) => log.log(`Task key repair deferred: ${error instanceof Error ? error.message : 'unavailable'}`));
        })(),
        (async () => {
            if (candidates?.artifacts === false) return;
            if (!isCurrent()) return;
            await prepareOwedArtifactRecipientKeys({
                credentials, encryption, artifactDataKeys, serverId: scope.serverId, request: createServerFetchForActiveServer(undefined, { credentials, isCurrent }),
            }).catch((error: unknown) => log.log(`Artifact key repair deferred: ${error instanceof Error ? error.message : 'unavailable'}`));
        })(),
        (async () => {
            if (candidates?.machinePresets === false) return;
            const { prepareOwedMachinePresetKeys } = await import('../machines/machinePresetRecipientRepair');
            if (!isCurrent()) return;
            await prepareOwedMachinePresetKeys(scope).catch((error: unknown) =>
                log.log(`Preset key repair deferred: ${error instanceof Error ? error.message : 'unavailable'}`));
        })(),
    ]);
}
