import { randomUUID } from 'node:crypto';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { bindHomeCloudCredentialMaterializer } from '@/app/session/cloud/homeCloudCredentialMaterializer';
import type { HostedMachineProviderModule } from './hostedMachineProviderImports';

/**
 * Renews the browser sign-in of a Plain Account that is about to end, when no device may be on to do it. Only one of the
 * Home and the person's devices renews at a time: a refresh token often works once.
 */
export async function renewHostedMachineSignIn(input: Readonly<{
    ownerAccountId: string; ref: QualifiedConnectedAccountRef; expiresAtMs: number;
    requestId: string; resource: Readonly<{ resourceId: string; resourceRevision: number }>; provider: HostedMachineProviderModule;
}>): Promise<'renewed' | 'refused' | 'unavailable'> {
    const { ownerAccountId, ref, provider, resource: { resourceId, resourceRevision } } = input;
    const { id, version } = { version: '0.0.0', ...provider.PLUGIN.manifest };
    try {
        await bindHomeCloudCredentialMaterializer({
            service: { pluginId: id, localId: provider.ACCOUNT_ID },
            admission: { resourceId, revision: resourceRevision, ownerAccountId, ref },
            occurrenceId: randomUUID(),
            invocation: { plugin: { id, version }, surface: 'plugin', invokedAtMs: Date.now(),
                requestId: input.requestId, requesterAccount: { accountId: ownerAccountId } },
            runtime: {
                refresh: provider.connectedAccountRuntime.refresh,
                async materialize(_request, context) {
                    // Another end means that a device has renewed it meanwhile.
                    if (Number(await context.credentials.get('expiresAtMs')) === input.expiresAtMs) throw new PluginError({ code: 'reconnect_required' });
                    return { kind: 'environment', env: {} };
                },
            },
        })({ kind: 'environment', keys: [] }, { signal: new AbortController().signal, registerSecret() {} });
        return 'renewed';
    } catch (error) {
        return isPluginError(error) && error.code === 'reauth_required' ? 'refused' : 'unavailable';
    }
}
