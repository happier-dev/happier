import { createHomeMediaService } from '@happier-dev/cli-common/plugins/registration';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import axios from '@/api/client/credentialAxios';
import { readServerFeaturesSnapshotForRead } from '@/features/serverFeaturesSnapshotStore';
import { readHostAdmittedReviewedChildHttpProofV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { createExternalActionRequesterServerRequestHeaders, resolveExternalActionRequesterServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import type { PluginInvocationServicesSeed } from './types';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';

/** Use the same admitted requester as Account storage and credential-backed Actions. */
export function bindHomeMedia(seed: PluginInvocationServicesSeed): PluginServices['homeMedia'] {
    const account = seed.requesterAccount ?? seed.growthPlacementAccount;
    if (!account) return undefined;
    const authorization = seed.externalActionContext?.externalActionExecutionAuthorization
        ?? seed.approvalContext?.externalActionExecutionAuthorization;
    const context = seed.approvalContext;
    const child = readHostAdmittedReviewedChildHttpProofV1(context);
    const signedRequest = child && context
        ? (request: Readonly<{ method: string; path: string; body?: unknown }>) => resolveExternalActionRequesterServerRequestHeaders({
            context, effectActionId: child.actionId, serverHttpBaseUrl: account.serverHttpBaseUrl, ...request,
        })
        : createExternalActionRequesterServerRequestHeaders({ signal: seed.signal,
            ...(authorization ? { externalActionExecutionAuthorization: authorization } : {}) });
    return createHomeMediaService({
        isBundled: seed.sourceCustody?.kind === 'bundled_first_party',
        surface: seed.surface,
        async readAskBeforeLoadingExternalGifs() {
            await seed.requesterAccount?.prepareSettings?.(seed.signal);
            const snapshot = seed.requesterAccount?.readSnapshot();
            if (!snapshot) throw createRequesterSettingsUnavailableError('requester_account_settings');
            return snapshot.settings.askBeforeLoadingExternalGifs;
        },
        async readFeatures() {
            const snapshot = await readServerFeaturesSnapshotForRead({ serverUrl: account.serverHttpBaseUrl,
                token: account.credentials.token, signal: seed.signal, readOwner: seed.homeMediaReadFeatures });
            return snapshot?.status === 'ready' ? snapshot.features : undefined;
        },
        async request({ path, method, body }) {
            const headers = signedRequest ? await signedRequest({ path, method, body, signal: seed.signal })
                : authorization ? null : { authorization: `Bearer ${account.credentials.token}` };
            if (!headers) throw new PluginError({ code: 'authentication_required' });
            const response = await axios.request<unknown>({ url: `${account.serverHttpBaseUrl}${path}`, method,
                data: body, headers, signal: seed.signal,
                maxRedirects: 0, validateStatus: () => true });
            return response.data;
        },
        fail(code): never { throw new PluginError({ code }); },
    });
}
