import * as React from 'react';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import {
    GithubHomeAppInstallationV1Schema,
    PluginWebhookEndpointEnsureInputV1Schema,
    PluginWebhookEndpointEnsureResultV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { homeAppRefusal, readHomeAppRefusalCode } from '@/components/plugins/homeChannelApps/homeAppApproval';
import {
    isHomeChannelAppReturnFor,
    readHomeChannelAppReturn,
    recordHomeChannelAppReturn,
    subscribeHomeChannelAppReturn,
} from '@/components/plugins/homeChannelApps/homeChannelAppReturn';
import { randomUUID } from '@/platform/randomUUID';
import type { PluginWebhookEndpointUiActionExecutor } from '@/sync/api/plugins/webhooks/endpointActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type GithubHomeAppReturnStatus = Readonly<{ kind: 'finishing' } | { kind: 'back' } | { kind: 'connected' } | { kind: 'failed'; code: string }>;

/** Finishes an approval of this Home's GitHub app: the approved installation becomes this Account's webhook. */
export function useGithubHomeAppReturn(
    executeAction: PluginWebhookEndpointUiActionExecutor, ready: boolean, scope: ServerAccountScope | null = null,
): GithubHomeAppReturnStatus | null {
    const returned = React.useSyncExternalStore(subscribeHomeChannelAppReturn, readHomeChannelAppReturn, readHomeChannelAppReturn);
    const [status, setStatus] = React.useState<GithubHomeAppReturnStatus | null>(null);
    React.useEffect(() => {
        if (!ready || returned?.pluginId !== GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId || !isHomeChannelAppReturnFor(returned, scope)) return;
        recordHomeChannelAppReturn(null);
        // Changing the app's repositories at GitHub ends here too, without an approval to finish.
        if ('error' in returned && returned.error === 'approval_not_started') return setStatus({ kind: 'back' });
        setStatus({ kind: 'finishing' });
        void (async () => {
            if ('error' in returned) throw homeAppRefusal(returned.error);
            const { installationId, installationAuthorizationRef, targetMaterialization } =
                GithubHomeAppInstallationV1Schema.parse(JSON.parse(returned.installation));
            PluginWebhookEndpointEnsureResultV1Schema.parse(await executeAction('plugin.webhook.endpoint.ensure',
                PluginWebhookEndpointEnsureInputV1Schema.parse({
                    webhookContribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
                    targetMaterialization,
                    // One installation covers all its repositories, so every trigger on them shares this webhook.
                    sourceInstanceId: `github:installation:${installationId}`,
                    setup: { kind: 'githubSharedInstallationV1', installationId, installationAuthorizationRef },
                    idempotencyKey: randomUUID(),
                })));
            setStatus({ kind: 'connected' });
        })().catch((cause: unknown) => setStatus({ kind: 'failed', code: readHomeAppRefusalCode(cause) }));
    }, [executeAction, ready, returned, scope]);
    return status;
}
