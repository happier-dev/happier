import * as React from 'react';
import { z } from 'zod';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import type { DaemonContributionRegistryProjectionAutomationEligibleEventV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import { GITHUB_HOME_APP_INSTALL_PATH_V1, HOME_CHANNEL_APP_PLUGIN_IDS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { GithubHomeAppInstallResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { openHomeAppApproval, postToHome, readHomeAppRefusalCode } from '@/components/plugins/homeChannelApps/homeAppApproval';
import { homeChannelAppReturnHref } from '@/components/plugins/homeChannelApps/homeChannelAppReturn';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isWebhookAdministrationHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { resolvePluginEventAutomationObserverMaterialization } from './pluginEventAutomationObservationBinding';
import { supportsPluginEventAutomationObservationTransport } from './pluginEventAutomationDraft';
import {
    readPluginEventAutomationWebhookEndpoint,
    type ensurePluginEventAutomationWebhookEndpoint,
    type PluginEventAutomationWebhookEndpointResult,
} from './pluginEventAutomationWebhookEndpoint';

/** What the editor shows while the person approves this Home's app in GitHub. */
export type GithubHomeAppApproval = Readonly<{
    /** Opens GitHub; null while the Home hasn't said where. */
    open: (() => void) | null;
    checking: boolean;
    checkAgain: () => void;
    failure: string | null;
}>;

const repositorySource = z.object({ repository: z.object({ nameWithOwner: z.string() }) });
type EnsureInput = Parameters<typeof ensurePluginEventAutomationWebhookEndpoint>[0];

/**
 * Asks this Home to connect the source's repository through its own GitHub App, and waits while the person approves it.
 * The approval is finished in the window it opened; the Home then reports this Account's new webhook, and asking again
 * answers with it.
 */
async function ensureGithubHomeAppWebhookEndpoint(
    params: EnsureInput, show: (approval: GithubHomeAppApproval | null) => void,
): Promise<PluginEventAutomationWebhookEndpointResult> {
    const { accountLifetime, signal, eligibleEvent } = params;
    const targetMaterialization = resolvePluginEventAutomationObserverMaterialization(eligibleEvent, params.origin.origin);
    const source = repositorySource.safeParse(params.sourceConfig);
    if (!targetMaterialization || !source.success) return { kind: 'unavailable' };
    const ended = () => signal?.aborted === true || !accountLifetime.isCurrent();
    let wake = () => {};
    const onEnded = () => wake();
    signal?.addEventListener('abort', onEnded);
    const changes = subscribeHomeAccountChange(event => {
        if (isWebhookAdministrationHomeAccountChange(event, [])) wake();
    }, { serverIds: [accountLifetime.scope.serverId], reconnect: 'refresh' });
    let approval: GithubHomeAppApproval = { open: null, checking: false, checkAgain: onEnded, failure: null };
    const update = (next: Partial<GithubHomeAppApproval>) => { approval = { ...approval, ...next }; show(approval); };
    try {
        while (!ended()) {
            const woken = new Promise<void>(resolve => { wake = resolve; });
            try {
                const answer = GithubHomeAppInstallResultV1Schema.parse(await postToHome(accountLifetime, GITHUB_HOME_APP_INSTALL_PATH_V1, {
                    repository: source.data.repository.nameWithOwner, targetMaterialization,
                }));
                if (ended()) break;
                if ('connected' in answer) {
                    const found = await readPluginEventAutomationWebhookEndpoint({
                        webhookEndpointId: answer.connected.webhookEndpointId, expectedPluginId: eligibleEvent.event.identity.pluginId,
                        expectedSourceInstanceId: answer.connected.sourceInstanceId, accountLifetime, signal, executeAction: params.executeAction,
                    });
                    if (ended()) break;
                    if (found.kind === 'available'
                        && arePluginMachineMaterializationRefsEqual(found.binding.targetMaterialization, targetMaterialization)) {
                        return { kind: 'available', endpoint: found.binding.endpoint, connected: answer.connected };
                    }
                    update({ open: null, checking: false, failure: found.kind === 'available' ? 'other_computer' : 'request_failed' });
                } else {
                    const { authorizeUrl } = answer;
                    update({ checking: false, failure: null, open: () => {
                        void openHomeAppApproval(accountLifetime, 'github', authorizeUrl, homeChannelAppReturnHref(HOME_CHANNEL_APP_PLUGIN_IDS_V1.github))
                            .catch((cause: unknown) => { if (!ended()) update({ failure: readHomeAppRefusalCode(cause) }); });
                    } });
                }
            } catch (cause) {
                if (ended()) break;
                update({ checking: false, failure: readHomeAppRefusalCode(cause) });
            }
            await woken;
            if (!ended()) update({ checking: true });
        }
        return { kind: 'unavailable' };
    } finally {
        signal?.removeEventListener('abort', onEnded);
        changes();
        show(null);
    }
}

/** Delivery through this Home's own GitHub App: whether this Event and Home offer it, and its approval while one waits. */
export function useGithubHomeAppDelivery(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1 | null,
    accountLifetime: ServerAccountScopeLifetime | null,
) {
    const suits = event !== null && supportsPluginEventAutomationObservationTransport(event, 'durablePush')
        && arePluginContributionIdentitiesEqual(event.setupAction.identity,
            { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_EVENT_SETUP_ACTIONS_V1.repository });
    const features = useServerFeaturesSnapshotForServerId(accountLifetime?.scope.serverId ?? null, { enabled: suits && accountLifetime !== null });
    const offered = suits && features.status === 'ready'
        && features.features.capabilities.plugins?.homeChannelApps?.includes(HOME_CHANNEL_APP_PLUGIN_IDS_V1.github) === true;
    const [approval, setApproval] = React.useState<GithubHomeAppApproval | null>(null);
    const ensure = React.useCallback((input: EnsureInput) => ensureGithubHomeAppWebhookEndpoint(input, setApproval), []);
    return { offered, approval, ensure };
}
