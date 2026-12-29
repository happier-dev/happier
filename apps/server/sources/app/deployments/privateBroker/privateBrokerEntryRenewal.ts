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
type LifecycleInput = Credential & Readonly<{ http: ReturnType<typeof createFetchPluginHttpRuntime>; signal: AbortSignal }>;
export type HostedBrokerCredentialLifecycle<Material = string> = Readonly<{
    materialize(input: LifecycleInput): Promise<Material>;
    refresh(input: LifecycleInput & { stagedCredentials: ConnectedAccountCredentialStore }):
        ReturnType<ConnectedAccountRuntime['refresh']>;
}>;
type Grant<Material> = { ok: true; grant: Material; ref: BrokerEntryHeaderV1['ref'] } | ReturnType<typeof brokerFailure>;

export function createBrokerEntryRenewal<Material = string>(
    store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    keys: BrokerEntryKeyring,
    http: ReturnType<typeof createFetchPluginHttpRuntime>,
) {
    const { key } = keys;
    const renewing = new Map<string, Promise<Grant<Material>>>();

    async function useSavedRenewal(row: BrokerEntryRow, version: string, lifecycle: HostedBrokerCredentialLifecycle<Material>): Promise<Grant<Material>> {
        const [saved] = await store.readEntries([row.entry_digest]);
        if (!saved) return brokerUnavailable();
        if (saved.withdrawn) return brokerFailure('broker_credential_withdrawn');
        if (saved.entry_digest === row.entry_digest && (!saved.storage_version || BigInt(saved.storage_version) <= BigInt(version))) {
            return brokerUnavailable();
        }
        if (saved.reauth_required) return brokerFailure('reauth_required');
        const credential = await openBrokerStoredEntrySecret(keys, saved.scope, saved.envelope, brokerEntrySecret);
        if (!credential) return brokerUnavailable();
        const grant = await lifecycle.materialize({ ...credential, http, signal: new AbortController().signal });
        return { ok: true, grant, ref: saved.scope.ref };
    }

    async function renew(row: BrokerEntryRow, local: Credential, lifecycle: HostedBrokerCredentialLifecycle<Material>,
        operationId: string): Promise<Grant<Material>> {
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
                    const result = await lifecycle.refresh({ ...local, http, signal: new AbortController().signal,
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
                    const nextVersion = await store.settleEntryRenewal(digest, version, ownerId,
                        { envelope: { keyId: key.keyId, ciphertext: mutation.content.c } });
                    if (!nextVersion) throw new Error('Broker renewal did not settle on the admitted entry');
                    return { credentialRevision: nextVersion, configurationRevision: null };
                },
            });
            if (settlement.status === 'outcome_unknown') return brokerUnavailable();
            if (settlement.status === 'not_connected') {
                if (settlement.result.status !== 'reconnectRequired') return brokerUnavailable();
                const saved = await store.settleEntryRenewal(digest, version, ownerId, { reauthRequired: true });
                return saved ? brokerFailure('reauth_required') : brokerUnavailable();
            }
            const grant = await lifecycle.materialize({ ...credential, http, signal: new AbortController().signal });
            return { ok: true, grant, ref };
        } catch {
            return leaseRefused ? useSavedRenewal(row, version, lifecycle).catch(error =>
                isPluginError(error) && error.code !== 'outcome_unknown' ? brokerFailure(error.code) : brokerUnavailable()) : brokerUnavailable();
        }
    }

    return async function materialize(row: BrokerEntryRow, lifecycle: HostedBrokerCredentialLifecycle<Material>,
        operationId: string, signal: AbortSignal): Promise<Grant<Material>> {
        if (row.reauth_required) return brokerFailure('reauth_required');
        const { entry_digest: digest, scope } = row;
        const running = renewing.get(digest);
        if (running) return running;
        const credential = await openBrokerStoredEntrySecret(keys, scope, row.envelope, brokerEntrySecret);
        if (!credential) return brokerUnavailable();
        try {
            const grant = await lifecycle.materialize({ ...credential, http, signal });
            return { ok: true, grant, ref: scope.ref };
        } catch (error) {
            if (!isPluginError(error) || error.code === 'outcome_unknown') return brokerUnavailable();
            if (error.code !== 'reconnect_required') return brokerFailure(error.code);
            if (signal.aborted) return brokerUnavailable();
        }
        const concurrent = renewing.get(digest);
        if (concurrent) return concurrent;
        const pending = renew(row, credential, lifecycle, operationId).finally(() => renewing.delete(digest));
        renewing.set(digest, pending);
        return pending;
    };
}
