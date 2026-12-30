import { inTx } from '@/storage/inTx';
import { mintGrowthWorkerSecretUseInTx, type GrowthWorkerSecretPurpose } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/action-ids';
import { hostedBrokerPluginImports } from '@/app/plugins/hostedBrokerPluginImports';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { standaloneSocialGrantBelongsTo } from './standaloneSocialGrant';
import { acquireHostedQualifiedCredential } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';

export type HostedSocialCredentialResult =
    | Readonly<{ ok: true; value: Readonly<{ grant: string }> }>
    | Readonly<{ ok: false; error: string }>;

/** The claimed requester and the selected Saved Secret are the only Cloud credential operands. */
export async function acquireHostedSocialCredential(input: Readonly<{
    requesterAccountId: string;
    resourceId: string;
    purpose: GrowthWorkerSecretPurpose;
    expectedTeamId: string | null;
    expectedAccountRef: QualifiedConnectedAccountRef;
    jobId: string;
    expiresAt: Date;
    signal?: AbortSignal;
}>): Promise<HostedSocialCredentialResult> {
    input.signal?.throwIfAborted();
    const material = await inTx(async tx => {
        const minted = await mintGrowthWorkerSecretUseInTx(tx, {
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            purpose: input.purpose,
            expectedTeamId: input.expectedTeamId,
            jobId: input.jobId,
            expiresAt: input.expiresAt,
        });
        if (!minted.ok) return minted;
        return await readHostedWorkerMaterialInTx(tx, minted.value);
    });
    if (!material.ok) return material;
    if ('secretValue' in material.value) {
        if (!standaloneSocialGrantBelongsTo({ purpose: input.purpose, grant: material.value.secretValue, ref: input.expectedAccountRef })) {
            return { ok: false, error: 'cloud_credential_missing' };
        }
        const { readHostedSocialGrantFreshness } = await hostedBrokerPluginImports[SOCIAL_PLUGIN_ID].load();
        return readHostedSocialGrantFreshness({ purpose: input.purpose, grant: material.value.secretValue }) === 'valid'
            ? { ok: true, value: { grant: material.value.secretValue } }
            : { ok: false, error: 'reauth_required' };
    }
    if (!sameQualifiedConnectedAccountRef(material.value.ref, input.expectedAccountRef)) {
        return { ok: false, error: 'cloud_credential_missing' };
    }
    return await acquireQualifiedHostedSocialCredential({ ...input, ownerAccountId: material.value.ownerAccountId,
        ref: material.value.ref });
}

async function acquireQualifiedHostedSocialCredential(input: Readonly<{
    requesterAccountId: string; resourceId: string; purpose: GrowthWorkerSecretPurpose;
    jobId: string; expiresAt: Date; signal?: AbortSignal; ownerAccountId: string;
    ref: QualifiedConnectedAccountRef;
}>): Promise<HostedSocialCredentialResult> {
    const { ref } = input;
    const provider = ref.service.localId;
    const { invokeHostedSocialCredential, hostedSecretPurpose, isHostedSocialProvider } =
        await hostedBrokerPluginImports[SOCIAL_PLUGIN_ID].load();
    if (ref.service.pluginId !== SOCIAL_PLUGIN_ID || !isHostedSocialProvider(provider)
        || hostedSecretPurpose(provider) !== input.purpose) {
        return { ok: false, error: 'cloud_credential_missing' };
    }
    const result = await acquireHostedQualifiedCredential({ ownerAccountId: input.ownerAccountId,
        ref, jobId: input.jobId, refreshOwnerId: `hosted-growth:${input.jobId}`, signal: input.signal,
        materialize: async value => {
            const material = await invokeHostedSocialCredential({ ...value, operation: 'materialize', provider });
            return typeof material === 'string' ? material : null;
        },
        refresh: async value => {
            const result = await invokeHostedSocialCredential({
                ...value, operation: 'refresh', provider,
                stagedCredentials: (key, credential) => value.stagedCredentials.set(key, credential),
            });
            if (typeof result === 'string') throw new Error('Connected Account refresh returned material instead of a health result');
            return result;
        },
    });
    return result.ok ? { ok: true, value: { grant: result.value } } : { ok: false, error: result.error };
}
