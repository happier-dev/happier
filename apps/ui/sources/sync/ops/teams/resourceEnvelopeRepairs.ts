import type { AccountEnvelopeRepairCandidatesV1 } from '@happier-dev/protocol/account/profile';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { log } from '@/log';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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
            if (candidates && candidates.collections !== true) return;
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime || !areServerAccountScopesEqual(accountLifetime.scope, scope)) return;
            const current = () => isCurrent() && accountLifetime.isCurrent();
            try {
                const { repairOwedPluginCollectionRecipientsV1 } = await import('@happier-dev/protocol/plugins/data/collectionSharingClientV1');
                if (!current()) return;
                const request = createServerFetchForActiveServer(undefined, { credentials, isCurrent: current });
                await repairOwedPluginCollectionRecipientsV1({
                    accountId: scope.accountId,
                    readOwed: async () => {
                        const response = await request(PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.owed, {
                            method: 'GET', headers: { Authorization: `Bearer ${credentials.token}` },
                        }, { retry: 'none' });
                        return response.ok ? response.json() : null;
                    },
                    repair: async (ref, items) => {
                        const { createActivePluginCollectionClientForContractRef } = await import('@/sync/api/plugins/data/activePluginCollectionClient');
                        if (!current()) return;
                        const collection = await createActivePluginCollectionClientForContractRef({ ref, accountLifetime });
                        if (current() && collection.status === 'ready') await collection.client.repairOwedRecipients(items);
                    },
                });
            } catch {
                // Leave the work owed for the next existing wake or owner read.
            }
        })(),
        (async () => {
            if (candidates?.savedSecrets === false) return;
            const { repairCustodiedSavedSecretResourceEnvelopesBestEffort } = await import('../settings/savedSecretResourceOperations');
            if (!isCurrent()) return;
            await repairCustodiedSavedSecretResourceEnvelopesBestEffort({
                scope, encryption,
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
            if (candidates && candidates.discussions !== true) return;
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime || !areServerAccountScopesEqual(accountLifetime.scope, scope)) return;
            const { prepareOwedDiscussionRecipientKeys } = await import('@/sync/api/discussions/discussionActions');
            await prepareOwedDiscussionRecipientKeys(scope, () => isCurrent() && accountLifetime.isCurrent())
                .catch((error: unknown) => log.log(`Discussion key repair deferred: ${error instanceof Error ? error.message : 'unavailable'}`));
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
