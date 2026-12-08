import { inReadSnapshot } from '@/storage/inTx';
import { mintGrowthWorkerSecretUseInTx, type GrowthWorkerSecretPurpose } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { invokeHostedSocialCredential, hostedProviderForSecretPurpose, hostedSecretPurpose, isHostedSocialProvider,
    readHostedSocialGrantAccountId, readHostedSocialGrantFreshness, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/scheduled-posts';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { acquireHostedQualifiedCredential } from './hostedQualifiedConnectedAccount';

export type HostedSocialCredentialResult =
    | Readonly<{ ok: true; value: Readonly<{ grant: string }> }>
    | Readonly<{ ok: false; error: 'cloud_credential_missing' | 'reauth_required' | 'secret_requires_home_managed_storage'
        | 'resource_changed' | 'hosted_worker_use_not_allowed' | 'admission_expired' | 'resource_not_found'
        | 'invalid_usage_context' | 'external_secret_unsupported' | 'binding_not_found' | 'cloud_credential_unavailable' }>;

/** The claimed requester and exact selected resource revision are the only Cloud credential operands. */
export async function acquireHostedSocialCredential(input: Readonly<{
    requesterAccountId: string;
    resourceId: string;
    expectedRevision: number;
    purpose: GrowthWorkerSecretPurpose;
    expectedTeamId: string | null;
    expectedAccountRef: QualifiedConnectedAccountRef;
    jobId: string;
    expiresAt: Date;
    signal?: AbortSignal;
}>): Promise<HostedSocialCredentialResult> {
    input.signal?.throwIfAborted();
    const material = await inReadSnapshot(async tx => {
        const minted = await mintGrowthWorkerSecretUseInTx(tx, {
            requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId,
            expectedRevision: input.expectedRevision,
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
        if (readHostedSocialGrantAccountId({ purpose: input.purpose, grant: material.value.secretValue })
            !== input.expectedAccountRef.accountId
            || input.expectedAccountRef.service.pluginId !== SOCIAL_PLUGIN_ID
            || hostedProviderForSecretPurpose(input.purpose) !== input.expectedAccountRef.service.localId) {
            return { ok: false, error: 'cloud_credential_missing' };
        }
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
    requesterAccountId: string; resourceId: string; expectedRevision: number; purpose: GrowthWorkerSecretPurpose;
    jobId: string; expiresAt: Date; signal?: AbortSignal; ownerAccountId: string;
    ref: QualifiedConnectedAccountRef;
}>): Promise<HostedSocialCredentialResult> {
    const { ref } = input;
    if (ref.service.pluginId !== SOCIAL_PLUGIN_ID || !isHostedSocialProvider(ref.service.localId)
        || hostedSecretPurpose(ref.service.localId) !== input.purpose) {
        return { ok: false, error: 'cloud_credential_missing' };
    }
    const result = await acquireHostedQualifiedCredential({ ownerAccountId: input.ownerAccountId,
        ref, jobId: input.jobId, signal: input.signal,
        invoke: value => invokeHostedSocialCredential({ ...value, provider: ref.service.localId }),
    });
    return result.ok ? { ok: true, value: { grant: result.value } } : result;
}
