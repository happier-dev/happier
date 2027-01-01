import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import { PluginError, type LoggerService } from '@happier-dev/plugin-sdk';
import { computeConnectedAccountAccessTokenFingerprint, type ConnectedAccountReadContext, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { QualifiedConnectedAccountCredentialPayloadV1 } from '@happier-dev/protocol';
import { projectConnectedAccountLendableMaterialV1, readPersonalConnectedAccountSessionRefusalV1, type CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';

import type { HostedBrokerCredentialLifecycle } from './privateBrokerEntryRenewal';
import type { BrokerEntryRow } from './privateBrokerStore';

export type HostedBrokerConnectedAccounts = Readonly<{
    manifest: unknown;
    refreshByService: Readonly<Record<string, ConnectedAccountRuntime['refresh']>>;
}>;

/** Service logs carry no plugin-controlled text; a provider's note about its own renewal must not stop it. */
const silentLogger: LoggerService = { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} };

type SelectedEntry = Pick<BrokerEntryRow, 'scope' | 'entry_digest'>;
export type BrokerPersonalSessionCredentialRequest = Readonly<{
    row: SelectedEntry;
    placement: 'own' | 'rented';
    requester: Readonly<{
        accountId: string;
        sessionId?: string;
        requestId: string;
        authority: ConnectedAccountReadContext['authority'];
    }>;
    refusedAccessTokenFingerprint?: string;
}>;

/** Operate on a previously admitted entry. The destination and requester come from that admission. */
export function createBrokerPersonalSessionCredential(
    { manifest: rawManifest, refreshByService }: HostedBrokerConnectedAccounts,
    { row, placement, requester, refusedAccessTokenFingerprint }: BrokerPersonalSessionCredentialRequest,
): HostedBrokerCredentialLifecycle<QualifiedConnectedAccountCredentialPayloadV1> | typeof CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED | undefined {
    const { ref, authenticationModeId, settings } = row.scope;
    if (!('service' in ref)) return;
    const { service } = ref;
    const admitted = ingestPluginManifestV2(rawManifest);
    if (!admitted.ok || admitted.manifest.id !== service.pluginId || !Object.hasOwn(refreshByService, service.localId)) return;
    const { manifest } = admitted;
    const descriptor = manifest.contributes.connectedAccountDescriptors?.find(candidate => candidate.id === service.localId);
    const exportMode = descriptor?.authentication.modes.find(mode => mode.id === authenticationModeId);
    if (!exportMode || !('accessOnlyExport' in exportMode)) return;
    const { accessOnlyExport } = exportMode;
    if (!accessOnlyExport) return;
    const refusal = readPersonalConnectedAccountSessionRefusalV1({ accessOnlyExport }, placement === 'own');
    if (refusal) return refusal;
    const refresh = refreshByService[service.localId];
    return {
        async materialize({ credentialValues, signal }) {
            signal.throwIfAborted();
            const values = Object.fromEntries(Object.entries(credentialValues).flatMap(([key, value]) => value === null ? [] : [[key, value]]));
            const projection = projectConnectedAccountLendableMaterialV1({ accessOnlyExport, credential: { v: 1, values }, nowMs: Date.now() });
            if (!projection.ok && projection.code !== 'access_only_expired') {
                throw new PluginError({ code: projection.code, effectAttempted: false });
            }
            const accessToken = values[accessOnlyExport.accessTokenKey];
            if (!projection.ok || (refusedAccessTokenFingerprint && accessToken
                && computeConnectedAccountAccessTokenFingerprint(accessToken) === refusedAccessTokenFingerprint)) {
                throw new PluginError({ code: 'reconnect_required', effectAttempted: false });
            }
            return projection.credential;
        },
        refresh({ signal, http, credentialValues, configurationValues, stagedCredentials }) {
            const readValue = async (values: Readonly<Record<string, string | null>>, field: string, options?: { signal?: AbortSignal }) => {
                (options?.signal ?? signal).throwIfAborted();
                return Object.hasOwn(values, field) ? values[field] ?? null : null;
            };
            const services = createUnavailablePluginServices({ bindings: { logger: silentLogger } });
            return refresh({
                signal, invokedAtMs: Date.now(), surface: 'agent',
                plugin: { id: manifest.id, version: manifest.version },
                contribution: { id: service.localId, qualifiedId: buildQualifiedPluginContributionKey(service) },
                authority: requester.authority, requestId: requester.requestId, requesterAccount: { accountId: requester.accountId },
                ...(requester.sessionId ? { session: { id: requester.sessionId } } : {}),
                account: ref,
                configuration: {
                    target: { kind: 'account', account: ref, modeId: authenticationModeId }, revision: row.entry_digest, values: settings,
                    getSecret: (field, options) => readValue(configurationValues, field, options),
                },
                credentials: { get: (field, options) => readValue(credentialValues, field, options) },
                services: { ...services, http: { ...services.http, ...http } },
                operation: { operationId: requester.requestId, configurationRevision: row.entry_digest },
                stagedCredentials,
            }, { signal });
        },
    };
}
