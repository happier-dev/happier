import { randomUUID } from 'node:crypto';
import { HOSTED_QUALIFIED_CREDENTIAL_REFRESH_LEASE_MS, refreshQualifiedConnectedAccountAtOwner } from '@happier-dev/cli-common/connectedAccounts';
import type { ConnectedAccountCredentialStore } from '@happier-dev/cli-common/connectedAccounts/authenticationTypes';
import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { createBrokerEntrySealContextV1, type BrokerEntryHeaderV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import type { z } from 'zod/mini';

import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { brokerEntrySecret, openBrokerStoredEntrySecret, sealBrokerEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { BrokerEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type Credential = z.output<typeof brokerEntrySecret>;
type LifecycleInput = Credential & Readonly<{ destination: BrokerEntryHeaderV1['destination']; http: ReturnType<typeof createFetchPluginHttpRuntime>; signal: AbortSignal }>;
export type HostedBrokerCredentialLifecycle<Material = string> = Readonly<{
    materialize(input: LifecycleInput): Promise<Material>;
    validateReplacement?(input: LifecycleInput & { settings: BrokerEntryHeaderV1['settings'] }): Promise<void>;
    refresh(input: LifecycleInput & { stagedCredentials: ConnectedAccountCredentialStore }):
        ReturnType<ConnectedAccountRuntime['refresh']>;
}>;
type Grant<Material> = { ok: true; grant: Material; ref: BrokerEntryHeaderV1['ref'] } | ReturnType<typeof brokerFailure>;
type Renewal = { ok: true; credential: Credential; ref: BrokerEntryHeaderV1['ref']; entryDigest: string } | ReturnType<typeof brokerFailure>;

export function createBrokerEntryRenewal(
    store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    keys: BrokerEntryKeyring,
    http: ReturnType<typeof createFetchPluginHttpRuntime>,
) {
    const { key } = keys;
    // Share credential renewal only. Each caller materializes in its own invocation context and redaction scope.
    const renewing = new Map<string, Promise<Renewal>>();

    async function useSavedRenewal<Material>(
        row: BrokerEntryRow, version: string, lifecycle: HostedBrokerCredentialLifecycle<Material>,
        operationId: string, signal: AbortSignal, exactEntry: boolean,
    ): Promise<Renewal> {
        const [saved] = await store.readEntries([row.entry_digest]);
        if (!saved) return brokerUnavailable();
        if (saved.withdrawn) return brokerFailure('broker_credential_withdrawn');
        if (exactEntry && saved.entry_digest !== row.entry_digest) return brokerFailure('broker_credential_replaced');
        if (saved.entry_digest === row.entry_digest && (!saved.storage_version || BigInt(saved.storage_version) <= BigInt(version))) {
            return brokerUnavailable();
        }
        if (saved.reauth_required) return brokerFailure('reauth_required');
        const credential = await openBrokerStoredEntrySecret(keys, saved.scope, saved.envelope, brokerEntrySecret);
        if (!credential) return brokerUnavailable();
        try {
            await lifecycle.materialize({ ...credential, destination: saved.scope.destination, http, signal });
            return { ok: true, credential, ref: saved.scope.ref, entryDigest: saved.entry_digest };
        } catch (error) {
            if (!isPluginError(error) || error.code === 'outcome_unknown') return brokerUnavailable();
            if (error.code !== 'reconnect_required') return brokerFailure(error.code);
            if (signal.aborted) return brokerUnavailable();
            return renew(saved, credential, lifecycle, operationId, signal, exactEntry);
        }
    }

    async function renew<Material>(row: BrokerEntryRow, local: Credential, lifecycle: HostedBrokerCredentialLifecycle<Material>,
        operationId: string, signal: AbortSignal, exactEntry: boolean): Promise<Renewal> {
        const { scope: { ref, authenticationModeId }, entry_digest: digest, storage_version: version } = row;
        if (!version || !('service' in ref)) return brokerUnavailable();
        const ownerId = randomUUID();
        let credential = local;
        let leaseRefused = false;
        try {
            const settlement = await refreshQualifiedConnectedAccountAtOwner({
                account: ref, ownerId, operationId, leaseMs: HOSTED_QUALIFIED_CREDENTIAL_REFRESH_LEASE_MS,
                singleProcessCredential: { ref, revisionSemantics: 'revisioned', credentialRevision: version, configurationRevision: null },
                async acquireRefreshLease({ lease }) {
                    const now = Date.now();
                    const leaseUntil = now + lease.ttlMs;
                    const acquired = await store.acquireEntryRenewal(digest, version, ownerId, now, leaseUntil);
                    leaseRefused = !acquired;
                    return { acquired, ownerId, credentialRevision: version, leaseUntil };
                },
                async invokeRefreshWithReceipt({ operation }) {
                    const result = await lifecycle.refresh({ ...local, destination: row.scope.destination, http, signal: new AbortController().signal,
                        stagedCredentials: operation.stagedCredentials });
                    return { result, basis: {
                        credentialRevision: version, credentialConfigurationRevision: null, runtimeConfigurationRevision: digest,
                        occurrenceId: operationId, sourceCustody: { kind: 'host' as const }, isCurrent: () => true,
                        async prepareCredentialReplacement(mutation) {
                            const values = { ...local.credentialValues, ...mutation.set };
                            for (const deleted of mutation.delete) delete values[deleted];
                            credential = { ...local, credentialValues: values };
                            const envelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(row.scope, key.keyId), credential);
                            return { authenticationModeId, metadata: { scopes: [] }, content: { t: 'encrypted' as const, c: envelope.ciphertext } };
                        },
                    } };
                },
                async mutateCredential({ mutation }) {
                    if (mutation.content.t !== 'encrypted') throw new Error('Broker renewal requires a sealed credential');
                    const prepared = { keyId: key.keyId, ciphertext: mutation.content.c };
                    const nextVersion = await store.settleEntryRenewal(digest, version, ownerId, {
                        seal: async scope => scope.ownerSigningPublicKey === row.scope.ownerSigningPublicKey ? prepared
                            : sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId), credential),
                    });
                    if (!nextVersion) throw new Error('Broker renewal did not settle on the admitted entry');
                    return { credentialRevision: nextVersion, configurationRevision: null };
                },
            });
            if (settlement.status === 'outcome_unknown') return brokerUnavailable();
            if (settlement.status === 'not_connected') {
                if (settlement.result.status !== 'reconnectRequired') {
                    await store.releaseEntryRenewal(digest, version, ownerId);
                    return brokerUnavailable();
                }
                const saved = await store.settleEntryRenewal(digest, version, ownerId, { reauthRequired: true });
                return saved ? brokerFailure('reauth_required') : brokerUnavailable();
            }
            return { ok: true, credential, ref, entryDigest: digest };
        } catch {
            return leaseRefused ? useSavedRenewal(row, version, lifecycle, operationId, signal, exactEntry).catch(() => brokerUnavailable()) : brokerUnavailable();
        }
    }

    return async function materialize<Material>(row: BrokerEntryRow, lifecycle: HostedBrokerCredentialLifecycle<Material>,
        operationId: string, signal: AbortSignal, { exactEntry = false, allowRefresh = true } = {}): Promise<Grant<Material>> {
        if (row.reauth_required) return brokerFailure('reauth_required');
        const { entry_digest: digest, scope } = row;
        let pending = allowRefresh ? renewing.get(digest) : undefined;
        if (!pending) {
            const credential = await openBrokerStoredEntrySecret(keys, scope, row.envelope, brokerEntrySecret);
            if (!credential) return brokerUnavailable();
            try {
                const grant = await lifecycle.materialize({ ...credential, destination: scope.destination, http, signal });
                return { ok: true, grant, ref: scope.ref };
            } catch (error) {
                if (!isPluginError(error) || error.code === 'outcome_unknown') return brokerUnavailable();
                if (error.code !== 'reconnect_required') return brokerFailure(error.code);
                if (!allowRefresh) return brokerFailure(error.code);
                if (signal.aborted) return brokerUnavailable();
            }
            pending = renewing.get(digest);
            if (!pending) {
                pending = renew(row, credential, lifecycle, operationId, signal, exactEntry).finally(() => renewing.delete(digest));
                renewing.set(digest, pending);
            }
        }
        const renewal = await pending;
        if (!renewal.ok) return renewal;
        if (exactEntry && renewal.entryDigest !== digest) return brokerFailure('broker_credential_replaced');
        try {
            const grant = await lifecycle.materialize({ ...renewal.credential, destination: scope.destination, http, signal });
            return { ok: true, grant, ref: renewal.ref };
        } catch (error) {
            return isPluginError(error) && error.code !== 'outcome_unknown' ? brokerFailure(error.code) : brokerUnavailable();
        }
    };
}
