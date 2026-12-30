import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { artifactKindsMayIncludeKindV1, readArtifactKindsChangeHintV1 } from '@happier-dev/protocol/changes';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { observeAccountChangeRows } from '@/api/observeAccountChanges';
import { configuration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import type { RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';

import {
    createStablePluginApprovalQueueOwner,
    type StablePluginApprovalQueueOwner,
} from './approvalQueue';
import { resolvePluginObservationAccount, type ReadLocalPluginObservationAccount } from './observationAccount';

const approvalKinds = Object.values(APPROVAL_ARTIFACT_KINDS_V1);

export function createProductionPluginApprovalQueueOwner(params?: Readonly<{
    readCredentials?: typeof readStoredCredentials;
    actionsSettingsProvider?: RuntimeActionSettingsProvider;
    readLocalObservationAccount?: ReadLocalPluginObservationAccount;
    recordDiagnostic?: Parameters<typeof createStablePluginApprovalQueueOwner>[0]['recordDiagnostic'];
}>): StablePluginApprovalQueueOwner {
    const readCredentials = params?.readCredentials ?? readStoredCredentials;
    const readLocal = params?.readLocalObservationAccount ?? (async () => {
        const serverId = configuration.activeServerId;
        const serverUrl = resolveServerHttpBaseUrl();
        const credentials = await readCredentials({ serverId }).catch(() => null);
        return credentials ? { credentials, serverId, serverUrl } : null;
    });
    return createStablePluginApprovalQueueOwner({
        async resolveExecutor() {
            const credentials = await readCredentials().catch(() => null);
            if (!credentials) return null;
            // Runner services are installed before an approval needs an Action
            // executor; admission resolves that enclosing runtime on demand.
            const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
            return createCliActionExecutorFromCredentials({
                credentials,
                ...(params?.actionsSettingsProvider
                    ? { actionsSettingsProvider: params.actionsSettingsProvider }
                    : {}),
            });
        },
        async resolveWatch(seed) {
            const account = await resolvePluginObservationAccount(seed, readLocal);
            if (!account) return null;
            const { credentials, serverUrl } = account;
            const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
            const executor = createCliActionExecutorFromCredentials({
                credentials,
                serverId: account.serverId ?? configuration.activeServerId,
                serverApiUrl: serverUrl,
                ...(account.kind === 'local' && params?.actionsSettingsProvider
                    ? { actionsSettingsProvider: params.actionsSettingsProvider }
                    : {}),
            });
            return {
                executor: {
                    execute(actionId, input, context) {
                        return executor.execute(actionId, input, {
                            actionRequestAttributionV1: seed.approvalContext?.actionRequestAttributionV1,
                            externalActionExecutionAuthorization: seed.approvalContext?.externalActionExecutionAuthorization,
                            externalActionCredential: seed.approvalContext?.externalActionCredential,
                            externalActionTarget: seed.approvalContext?.externalActionTarget,
                            ...context,
                            runtimeAccountId: seed.approvalContext?.runtimeAccountId ?? account.accountId ?? undefined,
                        });
                    },
                },
                subscribe(deliver, onError) {
                    const observation = observeAccountChangeRows({
                        token: credentials.token, serverUrl, kinds: ['artifact'],
                    }, {
                        onRows(rows) {
                            if (rows.some(row => row.kind === 'artifact'
                                && artifactKindsMayIncludeKindV1(readArtifactKindsChangeHintV1(row.hint), approvalKinds))) deliver();
                        },
                        onReconnected: deliver,
                        onError,
                    });
                    return { dispose: () => { void observation.dispose().catch(error => params?.recordDiagnostic?.(seed, error)); } };
                },
            };
        },
        ...(params?.recordDiagnostic ? { recordDiagnostic: params.recordDiagnostic } : {}),
    });
}
