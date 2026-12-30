import { randomBytes } from 'node:crypto';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { db } from '@/storage/db';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';
import { readQualifiedConnectedAccountConfiguration, readQualifiedConnectedAccountCredentialCustodyInTx, readQualifiedConnectedServiceCredential,
    acquireQualifiedConnectedServiceRefreshLease, mutateQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredentialHealth,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { HOSTED_QUALIFIED_CREDENTIAL_REFRESH_LEASE_MS, prepareQualifiedConnectedAccountCredentialPayload, refreshQualifiedConnectedAccountAtOwner,
    parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts';
import type { ConnectedAccountCredentialStore } from '@happier-dev/cli-common/connectedAccounts/authenticationTypes';
import { createFetchPluginHttpRuntime, createPluginHttpService } from '@happier-dev/cli-common/plugins/http';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { ConnectedAccountRuntime, ConnectedAccountRuntimeConfiguration } from '@happier-dev/plugin-sdk/connected-accounts';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { openQualifiedConnectedAccountContentEnvelope, QualifiedConnectedAccountCredentialSecretUnavailableError,
    resolveQualifiedConnectedAccountCredentialValuesV1, sealQualifiedConnectedAccountContentEnvelope,
    type QualifiedConnectedAccountCredentialPayloadV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { ConnectedServiceCredentialKind, ConnectedServiceCredentialRevisionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { HomeCloudSessionCredentialCopyV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

export type HostedQualifiedCredentialInvocation = Readonly<{
    authenticationModeId: string;
    credentialKind: ConnectedServiceCredentialKind | null | undefined;
    credentialRevision: ConnectedServiceCredentialRevisionV1;
    credentialValues: Readonly<Record<string, string | null>>;
    configurationValues: Readonly<Record<string, string | null>>;
    configuration: ConnectedAccountRuntimeConfiguration;
    http: ReturnType<typeof createPluginHttpService>;
    signal: AbortSignal;
}>;

export type HostedQualifiedCredentialResult<Material> = Readonly<{ ok: true; value: Material; credentialRevision: ConnectedServiceCredentialRevisionV1 }>
    | Readonly<{ ok: false; error: 'cloud_credential_missing' | 'reauth_required'
        | 'secret_requires_home_managed_storage' | 'cloud_credential_unavailable' | 'broker_operation_unavailable' }>
    | Readonly<{ ok: false; error: string; pluginError: PluginError }>;

/** Acquire and refresh the exact qualified Connected Account for an admitted hosted effect. */
export async function acquireHostedQualifiedCredential<Material>(input: Readonly<{
    ownerAccountId: string;
    ref: QualifiedConnectedAccountRef;
    jobId: string;
    refreshOwnerId: string;
    signal?: AbortSignal;
    /** Read inside the caller's transaction. Such a caller never refreshes: its `materialize` returns material or throws. */
    tx?: Tx;
    /** Supplied only by the Home Cloud Saved Secret reader after exact owner/purpose admission. Null: the owner's permission holds no key now. */
    cloudSessionCredential?: HomeCloudSessionCredentialCopyV1 | null;
    readReferencedSecrets?(references: readonly string[]): Promise<ReadonlyMap<string, string> | Readonly<{ error: 'broker_operation_unavailable' }>>;
    materialize(input: HostedQualifiedCredentialInvocation): Promise<Material | null>;
    refresh(input: HostedQualifiedCredentialInvocation & Readonly<{ stagedCredentials: ConnectedAccountCredentialStore }>):
        ReturnType<ConnectedAccountRuntime['refresh']>;
}>): Promise<HostedQualifiedCredentialResult<Material>> {
    const { ref, ownerAccountId } = input;
    const owner = await (input.tx ?? db).account.findUnique({
        where: { id: ownerAccountId }, select: { encryptionMode: true },
    });
    if (!owner) return { ok: false, error: 'cloud_credential_missing' };
    const encryptedAccount = owner.encryptionMode === 'e2ee';
    const copy = encryptedAccount ? input.cloudSessionCredential : undefined;
    if (owner.encryptionMode !== 'plain' && !copy) {
        return { ok: false, error: copy === null ? 'cloud_credential_missing' : 'secret_requires_home_managed_storage' };
    }
    if (isHappierCloudCredentialDeployment()) {
        const readCustody = (tx: Tx) => readQualifiedConnectedAccountCredentialCustodyInTx(tx, { accountId: ownerAccountId, ref });
        const custody = input.tx ? await readCustody(input.tx) : await inReadSnapshot(readCustody);
        if (!custody) return { ok: false, error: 'cloud_credential_missing' };
        if (custody.secretLocation === 'broker') return { ok: false, error: 'secret_requires_home_managed_storage' };
        return { ok: false, error: 'broker_operation_unavailable' };
    }
    const account = await readQualifiedConnectedServiceCredential({ accountId: ownerAccountId, ref, tx: input.tx });
    if (account.status === 'storage_mode_mismatch') return { ok: false, error: 'secret_requires_home_managed_storage' };
    if (account.status === 'not_found') return { ok: false, error: 'cloud_credential_missing' };
    if (account.status !== 'resolved') {
        return { ok: false, error: 'reauth_required' };
    }
    const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, ...account.credential });
    if (snapshot.metadata.secretLocation === 'broker') return { ok: false, error: 'secret_requires_home_managed_storage' };
    if (snapshot.revisionSemantics !== 'revisioned' || snapshot.authenticationModeId === null) {
        return { ok: false, error: 'reauth_required' };
    }
    const authenticationModeId = snapshot.authenticationModeId;
    const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(globalThis.fetch) });
    const signal = input.signal ?? new AbortController().signal;
    if (copy) {
        if (snapshot.content.t !== 'encrypted' || snapshot.metadata.kind !== 'token') {
            return { ok: false, error: 'secret_requires_home_managed_storage' };
        }
        if (copy.credentialRevision !== snapshot.credentialRevision) return { ok: false, error: 'cloud_credential_missing' };
        try {
            signal.throwIfAborted();
            const material = await input.materialize({
                authenticationModeId, credentialKind: snapshot.metadata.kind, credentialRevision: snapshot.credentialRevision,
                credentialValues: copy.values, configurationValues: {},
                configuration: { target: { kind: 'account', account: ref, modeId: authenticationModeId },
                    revision: 'unconfigured', values: {}, async getSecret() { return null; } },
                http, signal,
            });
            return material === null ? { ok: false, error: 'reauth_required' }
                : { ok: true, value: material, credentialRevision: snapshot.credentialRevision };
        } catch (error) {
            if (!isPluginError(error)) return { ok: false, error: 'cloud_credential_unavailable' };
            if (error.code === 'reconnect_required') return { ok: false, error: 'reauth_required' };
            return { ok: false, error: error.code, pluginError: error };
        }
    }
    if (snapshot.content.t !== 'plain') return { ok: false, error: 'secret_requires_home_managed_storage' };
    const credential = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
        authenticationModeId, metadata: snapshot.metadata,
        plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: snapshot.content }),
    });
    async function readValues(payload: QualifiedConnectedAccountCredentialPayloadV1) {
        const references = Object.values(payload.secretRefs ?? {});
        if (!references.length) return payload.values;
        if (!input.readReferencedSecrets) throw new QualifiedConnectedAccountCredentialSecretUnavailableError();
        const secrets = await input.readReferencedSecrets(references);
        if ('error' in secrets) throw new PluginError({ code: secrets.error, effectAttempted: false });
        return (await resolveQualifiedConnectedAccountCredentialValuesV1(payload,
            async reference => secrets.get(reference) ?? null)).values;
    }
    const configuration = snapshot.configurationRevision === null ? null
        : await readQualifiedConnectedAccountConfiguration({ accountId: ownerAccountId, target: { kind: 'account', ref }, tx: input.tx });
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
    const runtimeConfiguration: ConnectedAccountRuntimeConfiguration = {
        target: { kind: 'account', account: ref, modeId: authenticationModeId },
        revision: snapshot.configurationRevision ?? 'unconfigured',
        values: configurationRecord?.values ?? {},
        async getSecret(fieldId, options) {
            (options?.signal ?? signal).throwIfAborted();
            return configurationRecord?.secretValues?.[fieldId] ?? null;
        },
    };
    type CredentialIdentity = Pick<typeof snapshot, 'authenticationModeId' | 'metadata' | 'credentialRevision'>;
    const invocation = (values: Readonly<Record<string, string | null>>, identity: CredentialIdentity = snapshot): HostedQualifiedCredentialInvocation => ({
        authenticationModeId: identity.authenticationModeId!, credentialKind: identity.metadata.kind, credentialRevision: identity.credentialRevision,
        credentialValues: values, configurationValues, configuration: runtimeConfiguration, http, signal,
    });
    const materialize = (values: Readonly<Record<string, string | null>>, identity?: CredentialIdentity) =>
        input.materialize(invocation(values, identity));
    let credentialValues: Readonly<Record<string, string>>;
    try {
        credentialValues = await readValues(credential);
    } catch (error) {
        if (isPluginError(error)) return { ok: false, error: error.code, pluginError: error };
        return { ok: false, error: error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError
            ? 'secret_requires_home_managed_storage' : 'cloud_credential_unavailable' };
    }
    try {
        const material = await materialize(credentialValues);
        if (material !== null) return { ok: true, value: material, credentialRevision: snapshot.credentialRevision };
    } catch (error) {
        if (!isPluginError(error)) return { ok: false, error: 'cloud_credential_unavailable' };
        if (error.code !== 'reconnect_required') return { ok: false, error: error.code, pluginError: error };
    }
    try {
        const settlement = await refreshQualifiedConnectedAccountAtOwner({
            account: ref, ownerId: input.refreshOwnerId, leaseMs: HOSTED_QUALIFIED_CREDENTIAL_REFRESH_LEASE_MS,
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
                const result = await mutateQualifiedConnectedServiceCredential({ accountId: ownerAccountId, ...mutation });
                if (result.status !== 'written') throw new Error(`Connected Account refresh settlement: ${result.status}`);
                return result;
            },
            invokeRefreshWithReceipt: async ({ operation }) => {
                const result = await input.refresh({
                    ...invocation(credentialValues), stagedCredentials: operation.stagedCredentials,
                });
                return { result, basis: {
                    credentialRevision: snapshot.credentialRevision,
                    credentialConfigurationRevision: snapshot.configurationRevision,
                    runtimeConfigurationRevision: snapshot.configurationRevision ?? 'unconfigured',
                    occurrenceId: input.jobId, sourceCustody: { kind: 'host' as const },
                    isCurrent: () => true,
                    prepareCredentialReplacement: mutation => {
                        const { metadata, plaintext } = prepareQualifiedConnectedAccountCredentialPayload({
                            ref, authenticationModeId, current: credential,
                            currentMetadata: snapshot.metadata, mutation, now: Date.now(),
                        });
                        return { authenticationModeId, metadata,
                            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential',
                                accountMode: 'plain', payload: plaintext, randomBytes }),
                        };
                    },
                } };
            },
        });
        if (settlement.status === 'not_connected' || settlement.status === 'outcome_unknown') {
            if (settlement.result.status !== 'reconnectRequired') return { ok: false, error: 'cloud_credential_unavailable' };
            // With no device on, only the Home learned it: the account says "sign in again" on every device.
            const now = Date.now();
            await mutateQualifiedConnectedServiceCredentialHealth({ accountId: ownerAccountId, ref,
                expectedCredentialRevision: snapshot.credentialRevision, expectedConfigurationRevision: snapshot.configurationRevision,
                health: { v: 1, status: 'needs_reauth', reconnectRequired: true, lastRefreshAttemptAt: now, lastRefreshFailureAt: now,
                    lastRefreshFailureKind: 'unknown' } })
                .catch((error: unknown) => warn({ module: 'hosted-connected-account', error }, 'Failed to record a refused sign-in'));
            return { ok: false, error: 'reauth_required' };
        }
        const refreshed = await readQualifiedConnectedServiceCredential({ accountId: ownerAccountId, ref });
        if (refreshed.status !== 'resolved' || refreshed.credential.revisionSemantics !== 'revisioned'
            || refreshed.credential.authenticationModeId === null || refreshed.credential.content.t !== 'plain') {
            return { ok: false, error: 'reauth_required' };
        }
        const latest = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
            authenticationModeId: refreshed.credential.authenticationModeId, metadata: refreshed.credential.metadata,
            plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: refreshed.credential.content }),
        });
        const material = await materialize(await readValues(latest), {
            authenticationModeId: refreshed.credential.authenticationModeId,
            metadata: refreshed.credential.metadata, credentialRevision: refreshed.credential.credentialRevision,
        });
        return material !== null
            ? { ok: true, value: material, credentialRevision: refreshed.credential.credentialRevision }
            : { ok: false, error: 'reauth_required' };
    } catch (error) {
        if (error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError) {
            return { ok: false, error: 'secret_requires_home_managed_storage' };
        }
        if (!isPluginError(error)) return { ok: false, error: 'cloud_credential_unavailable' };
        if (error.code === 'reconnect_required') return { ok: false, error: 'reauth_required' };
        return { ok: false, error: error.code, pluginError: error };
    }
}
