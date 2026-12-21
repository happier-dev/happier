import { randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import { readQualifiedConnectedAccountConfiguration, readQualifiedConnectedServiceCredential,
    acquireQualifiedConnectedServiceRefreshLease, mutateQualifiedConnectedServiceCredential,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { prepareQualifiedConnectedAccountCredentialPayload, refreshQualifiedConnectedAccountAtOwner,
    parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts';
import { createFetchPluginHttpRuntime, createPluginHttpService } from '@happier-dev/cli-common/plugins/http';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { openQualifiedConnectedAccountContentEnvelope,
    sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { ConnectedServiceCredentialRevisionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';

type Invocation = Readonly<{
    operation: 'refresh' | 'materialize';
    authenticationModeId: string;
    credentialValues: Readonly<Record<string, string | null>>;
    configurationValues: Readonly<Record<string, string | null>>;
    http: ReturnType<typeof createPluginHttpService>;
    signal: AbortSignal;
    stagedCredentials?: (key: string, value: string) => Promise<void>;
}>;

export type HostedQualifiedCredentialResult = Readonly<{ ok: true; value: string; credentialRevision: ConnectedServiceCredentialRevisionV1 }>
    | Readonly<{ ok: false; error: 'cloud_credential_missing' | 'reauth_required'
        | 'secret_requires_home_managed_storage' | 'cloud_credential_unavailable' }>;

/** Acquires and refreshes the qualified provider credential for its hosted caller. */
export async function acquireHostedQualifiedCredential(input: Readonly<{
    ownerAccountId: string;
    ref: QualifiedConnectedAccountRef;
    jobId: string;
    signal?: AbortSignal;
    invoke(input: Invocation): Promise<Awaited<ReturnType<ConnectedAccountRuntime['refresh']>> | string>;
}>): Promise<HostedQualifiedCredentialResult> {
    const { ref, ownerAccountId } = input;
    const owner = await db.account.findUnique({
        where: { id: ownerAccountId }, select: { encryptionMode: true },
    });
    if (!owner) return { ok: false, error: 'cloud_credential_missing' };
    if (owner.encryptionMode !== 'plain') return { ok: false, error: 'secret_requires_home_managed_storage' };
    const account = await readQualifiedConnectedServiceCredential({ accountId: ownerAccountId, ref });
    if (account.status === 'storage_mode_mismatch') return { ok: false, error: 'secret_requires_home_managed_storage' };
    if (account.status === 'not_found') return { ok: false, error: 'cloud_credential_missing' };
    if (account.status !== 'resolved') {
        return { ok: false, error: 'reauth_required' };
    }
    const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, ...account.credential });
    const { authenticationModeId } = snapshot;
    if (snapshot.revisionSemantics !== 'revisioned' || authenticationModeId === null) {
        return { ok: false, error: 'reauth_required' };
    }
    if (snapshot.content.t !== 'plain') return { ok: false, error: 'secret_requires_home_managed_storage' };
    const credential = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
        authenticationModeId, metadata: snapshot.metadata,
        plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: snapshot.content }),
    });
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
    const materialize = (values: Readonly<Record<string, string | null>>) => input.invoke({
        operation: 'materialize', authenticationModeId,
        credentialValues: values, configurationValues, http, signal,
    });
    try {
        const material = await materialize(credential.values);
        if (typeof material === 'string') return { ok: true, value: material, credentialRevision: snapshot.credentialRevision };
    } catch (error) {
        if (!isPluginError(error) || error.code !== 'reconnect_required') {
            return { ok: false, error: 'cloud_credential_unavailable' };
        }
    }
    try {
        const settlement = await refreshQualifiedConnectedAccountAtOwner({
            account: ref, ownerId: `hosted-growth:${input.jobId}`, leaseMs: 2 * 60_000,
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
                const result = await input.invoke({ operation: 'refresh', authenticationModeId,
                    credentialValues: credential.values,
                    configurationValues, http, signal, stagedCredentials: (key, value) => operation.stagedCredentials.set(key, value) });
                if (typeof result === 'string') throw new Error('Connected Account refresh returned material instead of a health result');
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
            return { ok: false, error: settlement.result.status === 'reconnectRequired'
                ? 'reauth_required' : 'cloud_credential_unavailable' };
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
        const material = await materialize(latest.values);
        return typeof material === 'string'
            ? { ok: true, value: material, credentialRevision: refreshed.credential.credentialRevision }
            : { ok: false, error: 'reauth_required' };
    } catch (error) {
        return { ok: false, error: isPluginError(error) && error.code === 'reconnect_required'
            ? 'reauth_required' : 'cloud_credential_unavailable' };
    }
}
