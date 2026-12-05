import { randomBytes } from 'node:crypto';
import { inReadSnapshot } from '@/storage/inTx';
import { mintGrowthWorkerSecretUseInTx, type GrowthWorkerSecretPurpose } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { acquireQualifiedConnectedServiceRefreshLease, mutateQualifiedConnectedServiceCredential,
    readQualifiedConnectedAccountConfiguration, readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { prepareQualifiedConnectedAccountCredentialPayload, refreshQualifiedConnectedAccountAtOwner } from '@happier-dev/cli-common/connectedAccounts';
import { createFetchPluginHttpRuntime, createPluginHttpService } from '@happier-dev/cli-common/plugins/http';
import { invokeHostedSocialCredential, hostedProviderForSecretPurpose, hostedSecretPurpose, isHostedSocialProvider,
    readHostedSocialGrantAccountId, readHostedSocialGrantFreshness, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/scheduled-posts';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { openQualifiedConnectedAccountContentEnvelope,
    sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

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
    const { ref, ownerAccountId } = input;
    if (ref.service.pluginId !== SOCIAL_PLUGIN_ID || !isHostedSocialProvider(ref.service.localId)
        || hostedSecretPurpose(ref.service.localId) !== input.purpose) {
        return { ok: false, error: 'cloud_credential_missing' };
    }
    const account = await inReadSnapshot(tx => tx.account.findUnique({
        where: { id: ownerAccountId }, select: { encryptionMode: true },
    }));
    if (!account) return { ok: false, error: 'cloud_credential_missing' };
    if (account.encryptionMode !== 'plain') return { ok: false, error: 'secret_requires_home_managed_storage' };
    const loaded = await readQualifiedConnectedServiceCredential({ accountId: ownerAccountId, ref });
    if (loaded.status === 'storage_mode_mismatch') return { ok: false, error: 'secret_requires_home_managed_storage' };
    if (loaded.status === 'not_found') return { ok: false, error: 'cloud_credential_missing' };
    if (loaded.status !== 'resolved' || loaded.credential.revisionSemantics !== 'revisioned') {
        return { ok: false, error: 'reauth_required' };
    }
    const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, ...loaded.credential });
    if (snapshot.content.t !== 'plain') return { ok: false, error: 'secret_requires_home_managed_storage' };
    const credential = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
        authenticationModeId: snapshot.authenticationModeId, metadata: snapshot.metadata,
        plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: snapshot.content }),
    });
    // A held key remains with its Saved Secret owner; this credential never copies it into an OAuth replacement.
    if (Object.keys(credential.secretRefs ?? {}).length > 0) return { ok: false, error: 'secret_requires_home_managed_storage' };
    const configuration = snapshot.configurationRevision === null ? null
        : await readQualifiedConnectedAccountConfiguration({ accountId: ownerAccountId, target: { kind: 'account', ref } });
    if (configuration && 'status' in configuration) return { ok: false, error: 'secret_requires_home_managed_storage' };
    if (snapshot.configurationRevision !== null
        && (!configuration || configuration.revisionSemantics !== 'revisioned'
            || configuration.configurationRevision !== snapshot.configurationRevision)) {
        return { ok: false, error: 'reauth_required' };
    }
    const configurationRecord = configuration ? parseConnectedAccountConfigurationRecordContent(
        openQualifiedConnectedAccountContentEnvelope({ kind: 'configuration', accountMode: 'plain', envelope: configuration.configurationContent }),
        configuration.configurationRevision, 'account') : null;
    const configurationValues = Object.fromEntries(Object.entries(configurationRecord?.values ?? {})
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(globalThis.fetch) });
    const signal = input.signal ?? new AbortController().signal;
    const materialize = (values: Readonly<Record<string, string>>) => invokeHostedSocialCredential({
        provider: ref.service.localId, operation: 'materialize', credentialValues: values,
        configurationValues, http, signal,
    });
    try {
        const grant = await materialize(credential.values);
        if (typeof grant === 'string') return { ok: true, value: { grant } };
    } catch (error) {
        if (!isPluginError(error) || error.code !== 'reconnect_required') {
            return { ok: false, error: 'cloud_credential_unavailable' };
        }
    }

    try {
        const settlement = await refreshQualifiedConnectedAccountAtOwner({
            account: ref, ownerId: `hosted-social:${input.jobId}`, leaseMs: 2 * 60_000,
            operationId: input.jobId, expectedCredential: snapshot, signal,
            acquireRefreshLease: async ({ lease }) => {
                const result = await acquireQualifiedConnectedServiceRefreshLease({
                    accountId: ownerAccountId, ref: lease.ref, expectedCredentialRevision: lease.expectedCredentialRevision,
                    ownerId: lease.ownerId, ttlMs: lease.ttlMs,
                });
                return result.status === 'resolved' ? result : { acquired: false, ownerId: lease.ownerId,
                    credentialRevision: snapshot.credentialRevision, leaseUntil: Date.now() };
            },
            mutateCredential: async ({ mutation }) => {
                const result = await mutateQualifiedConnectedServiceCredential({
                    accountId: ownerAccountId, ...mutation,
                });
                if (result.status !== 'written') throw new Error(`Connected Account refresh settlement: ${result.status}`);
                return result;
            },
            invokeRefreshWithReceipt: async ({ operation }) => {
                const result = await invokeHostedSocialCredential({ provider: ref.service.localId,
                    operation: 'refresh', credentialValues: credential.values, configurationValues, http, signal,
                    stagedCredentials: (key, value) => operation.stagedCredentials.set(key, value),
                });
                if (typeof result === 'string') throw new Error('Social refresh returned material instead of a health result');
                return { result, basis: {
                    credentialRevision: snapshot.credentialRevision,
                    credentialConfigurationRevision: snapshot.configurationRevision,
                    runtimeConfigurationRevision: snapshot.configurationRevision ?? 'unconfigured',
                    occurrenceId: input.jobId, sourceCustody: { kind: 'host' as const },
                    isCurrent: () => true,
                    prepareCredentialReplacement: mutation => {
                        const { metadata, plaintext } = prepareQualifiedConnectedAccountCredentialPayload({
                            ref, authenticationModeId: snapshot.authenticationModeId, current: credential,
                            currentMetadata: snapshot.metadata, mutation, now: Date.now(),
                        });
                        return { authenticationModeId: snapshot.authenticationModeId, metadata,
                            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential',
                                accountMode: 'plain', payload: plaintext, randomBytes }),
                        };
                    },
                } };
            },
        });
        if (settlement.status === 'not_connected' || settlement.status === 'outcome_unknown') {
            return { ok: false, error: settlement.result.status === 'reconnectRequired'
                ? 'reauth_required' : 'cloud_credential_unavailable' };
        }
        const refreshed = await readQualifiedConnectedServiceCredential({ accountId: ownerAccountId, ref });
        if (refreshed.status !== 'resolved' || refreshed.credential.content.t !== 'plain') {
            return { ok: false, error: 'reauth_required' };
        }
        const latest = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
            authenticationModeId: refreshed.credential.authenticationModeId, metadata: refreshed.credential.metadata,
            plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: refreshed.credential.content }),
        });
        const grant = await materialize(latest.values);
        return typeof grant === 'string' ? { ok: true, value: { grant } } : { ok: false, error: 'reauth_required' };
    } catch (error) {
        return { ok: false, error: isPluginError(error) && error.code === 'reconnect_required'
            ? 'reauth_required' : 'cloud_credential_unavailable' };
    }
}
