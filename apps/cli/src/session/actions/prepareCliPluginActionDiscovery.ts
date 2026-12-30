import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ActionCliFixedServerTarget } from '@/cli/actions/actionServerTarget';
import axios from '@/api/client/credentialAxios';
import { hasStoredSessionCredentialProvenance, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { readCurrentMountedAccountPluginExecutionSelection } from '@/plugins/runtime/readAccountPluginExecutionSelection';
import { getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { readCliPluginActionDiscovery } from './cliPluginActionDiscoveryScope';
import { ensureCliActionPolicySettings } from './ensureCliActionPolicySettings';

/** Reads the one descriptor selection that the canonical executor will dispatch. */
export async function prepareCliPluginActionDiscovery(params: Readonly<{
    action: PluginContributionIdentityV1;
    requestId: string;
    credentials: StoredCredentials;
    readCredentials(): Promise<StoredCredentials | null>;
    fixedServer: ActionCliFixedServerTarget | null;
    signal?: AbortSignal;
}>): Promise<ActionExecuteFailure | undefined> {
    const scope = readCliPluginActionDiscovery(params.requestId);
    if (!scope || !hasStoredSessionCredentialProvenance(params.credentials) || params.signal?.aborted) return;
    const credentials = params.credentials;
    return await runWithServerHttpBaseUrl(params.fixedServer ?? resolveServerHttpBaseUrl(), async () => {
        const serverHttpBaseUrl = resolveServerHttpBaseUrl();
        await ensureCliActionPolicySettings(credentials, serverHttpBaseUrl);
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const isCurrent = async () => !params.signal?.aborted
            && getActiveAccountSettingsSnapshotLifetimeToken() === lifetime;
        const { pluginId, localId } = params.action;
        const selection = await readCurrentMountedAccountPluginExecutionSelection({ pluginId,
            runtime: { credentials, serverHttpBaseUrl, isCurrent },
            ...(params.signal ? { signal: params.signal } : {}),
        }).catch((error: unknown) => {
            params.signal?.throwIfAborted();
            // Older Homes can hand exact Machine placement to the daemon.
            if (axios.isAxiosError(error) && (!error.response || error.response.status === 404 || error.response.status === 501)) return null;
            throw error;
        });
        if (!selection || !sameStoredCredentials(credentials, await params.readCredentials().catch(() => null))
            || !await isCurrent()) return undefined;
        if (selection.kind === 'unavailable' && selection.code !== 'plugin_account_execution_unavailable') {
            return { ok: false, errorCode: selection.code, error: selection.code };
        }
        scope.placement = { pluginId, localId, token: credentials.token, lifetime,
            serverHttpBaseUrl, selection, machine: false };
        return undefined;
    });
}
