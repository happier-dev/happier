import { TokenStorage, subscribeHomeCredentialMutations, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import {
    areAccountSettingsScopesEqual,
    type AccountEncryptionMigrationScope,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import { getActiveServerCertificateEndpoint, getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { isServerRuntimeTransportPublished } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { lendHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { createServerFetchAtEndpoint, isIdempotentServerRead, type ServerFetch } from '@/sync/http/client';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { isCapturedActiveServerCredentialAdmitted } from '@/sync/runtime/orchestration/connectionManager';

export type CapturedAccountSettingsRequest = AccountEncryptionMigrationScope & Readonly<{
    endpointUrl: string;
    credentials: AuthCredentials;
    request: ServerFetch;
    signal: AbortSignal;
    target: Readonly<{
        serverUrl: string;
        serverId: string;
        runtimeOrigin?: string | null;
        homeCarrier?: HomeCarrier;
        certificateEndpoint?: PreparedHomeCertificateEndpoint;
    }>;
    prepareCredentialAdoption(credentials: AuthCredentials): void;
    isCurrent(): boolean;
    dispose(): void;
}>;

/** Capture the endpoint and lifetime of a rendered Account Settings intent. */
export async function captureAccountSettingsRequest(params: Readonly<{
    credentials: AuthCredentials;
    settingsScope: AccountSettingsScope;
    signal?: AbortSignal;
}>): Promise<CapturedAccountSettingsRequest | null> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areAccountSettingsScopesEqual(lifetime.scope, params.settingsScope) || !lifetime.isCurrent()) return null;
    const activeServer = getActiveServerSnapshot();
    if (activeServer.serverId !== params.settingsScope.serverId || params.signal?.aborted
        || !isServerRuntimeTransportPublished(activeServer)) return null;
    const abortController = new AbortController();
    let adoptionCredentials: AuthCredentials | null = null;
    const abort = () => abortController.abort('account-settings-scope-retired');
    const retirement = lifetime.onRetire(abort);
    const credentialMutation = subscribeHomeCredentialMutations((event) => {
        if (event.serverId !== params.settingsScope.serverId) return;
        if (
            adoptionCredentials
            && event.credentials
            && event.credentials.token === adoptionCredentials.token
        ) {
            adoptionCredentials = null;
            return;
        }
        adoptionCredentials = null;
        abort();
    });
    params.signal?.addEventListener('abort', abort, { once: true });
    const homeCarrier = getActiveServerHomeCarrier();
    const certificateEndpoint = getActiveServerCertificateEndpoint();
    const isCurrent = (): boolean => lifetime.isCurrent() && !abortController.signal.aborted
        && getActiveServerCertificateEndpoint() === certificateEndpoint;
    const dispose = (): void => {
        retirement.dispose();
        credentialMutation();
        params.signal?.removeEventListener('abort', abort);
        abortController.abort('account-settings-request-settled');
    };
    // Settings can mount for the next Home before AuthContext publishes its
    // credentials. Admit the endpoint credential against the rendered sign-in.
    const endpointCredentials = (await TokenStorage.getCredentialsForServerUrl(
        activeServer.serverUrl,
        { serverId: params.settingsScope.serverId },
    ).catch(() => null)) ?? undefined;
    if (!isCurrent() || !isCapturedActiveServerCredentialAdmitted(params.settingsScope.serverId, endpointCredentials, params.credentials)) {
        dispose();
        return null;
    }
    const transport = {
        ...(activeServer.runtimeOrigin ? { runtimeOrigin: activeServer.runtimeOrigin } : {}),
        ...(homeCarrier ? { homeCarrier } : {}),
        ...(certificateEndpoint ? { certificateEndpoint } : {}),
    };
    const target = { serverUrl: activeServer.serverUrl, serverId: params.settingsScope.serverId, ...transport };
    const endpoint = { endpointUrl: target.serverUrl, serverId: target.serverId, credentials: endpointCredentials, ...transport };
    const read = createServerFetchAtEndpoint({ ...endpoint, signal: abortController.signal, isCurrent });
    const write = createServerFetchAtEndpoint(endpoint);
    const request = lendHttpConditionalTransportScope<ServerFetch>(async (path, init, options) => {
        if (!isCurrent()) throw new Error('Account Settings request scope changed');
        const readOnly = isIdempotentServerRead(init?.method ?? 'GET', path);
        // Retirement cancels reads, but an admitted write may already have committed.
        // Keep its acknowledgement observable on the original endpoint and bearer.
        const capturedRequest = readOnly ? read : write;
        const response = await capturedRequest(path, init, options);
        // A received mutation acknowledgement remains an external fact after
        // retirement. The one-shot writer parses it and keeps projection scoped;
        // read responses still fail closed before their content reaches callers.
        if (readOnly && !isCurrent()) {
            throw new Error('Account Settings request scope changed');
        }
        return response;
    }, read);
    return {
        scope: params.settingsScope,
        endpointUrl: activeServer.serverUrl,
        credentials: endpointCredentials,
        request,
        signal: abortController.signal,
        target,
        prepareCredentialAdoption(credentials: AuthCredentials): void {
            adoptionCredentials = credentials;
        },
        isCurrent,
        dispose,
    };
}
