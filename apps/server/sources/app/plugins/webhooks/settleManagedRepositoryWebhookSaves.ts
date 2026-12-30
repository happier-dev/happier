import type { AutomationTriggerDefinition } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { readManagedGithubRepositoryEventV1, readManagedGithubWebhookHomeUrlV1 } from '@happier-dev/protocol/automations/event-setup-result';

import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import type { AutomationListItem } from '@/app/automations/automationTypes';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { projectHomeIngressReachability } from '@/app/home/reachability/homeReachability';
import { resolveInferredPublicServerAccess } from '@/app/integrations/publicUrl/publicServerUrlInference';

import { registerManagedPluginWebhookForEndpoint } from './registerManagedPluginWebhookForEndpoint';
import { readManagedSep3415WebhookRequest, registerManagedSep3415Webhook, requestsManagedSep3415Webhook } from './registerManagedSep3415Webhook';

async function readWebhookAddress(request: object) {
    const access = await resolveInferredPublicServerAccess(await readRequestHomeEnv(request)).catch(() => null);
    const env = await readRequestHomeEnv(request, {
        inferred: access?.inferred ? { HAPPIER_PUBLIC_SERVER_URL: access.inferred.url } : {},
    });
    return readManagedGithubWebhookHomeUrlV1(projectHomeIngressReachability({ env, access }));
}

type ManagedRepositoryWebhookMutation = Readonly<{
    triggerId: string;
    managedGithubRepositoryId?: string;
    enabled?: boolean;
    trigger?: AutomationTriggerDefinition;
}>;

export async function admitManagedRepositoryWebhookSaves(
    request: object, mutations: readonly ManagedRepositoryWebhookMutation[],
): Promise<string | null> {
    const managed = mutations.filter(item => item.managedGithubRepositoryId !== undefined);
    const managedSep3415 = mutations.some(({ trigger, enabled }) =>
        enabled !== false && (!trigger || !('enabled' in trigger) || trigger.enabled !== false)
        && requestsManagedSep3415Webhook(trigger));
    if (managed.length === 0 && !managedSep3415) return null;
    const publicBaseUrl = await readWebhookAddress(request);
    if (publicBaseUrl === null && managedSep3415) throw new AutomationValidationError('mcp_webhook_home_unreachable');
    if (publicBaseUrl === null && managed.some(({ trigger }) => trigger?.kind === 'pluginEvent'
        && trigger.observationTransport.kind === 'checkpointedPull'
        && readManagedGithubRepositoryEventV1(trigger.eventRef) === 'push')) {
        throw new AutomationValidationError('github_webhook_home_unreachable');
    }
    return publicBaseUrl;
}

/** Runs after the Automation transaction has committed. Only the saved trigger can own the route. */
export async function settleManagedWebhookSaves(params: Readonly<{
    request: object;
    publicBaseUrl: string | null;
    accountId: string;
    accountMode: 'plain' | 'e2ee';
    automation: AutomationListItem;
    mutations: readonly ManagedRepositoryWebhookMutation[];
    forward: ForwardManagedPluginWebhookOperation;
}>) {
    const { automation, accountId, forward } = params;
    const triggers = new Map(automation.triggers.map(trigger => [trigger.id, trigger]));
    const saved = params.mutations.flatMap(mutation => {
        const trigger = triggers.get(mutation.triggerId);
        return trigger ? [{ trigger, repositoryId: mutation.managedGithubRepositoryId }] : [];
    });
    const github = saved.flatMap(({ trigger, repositoryId }) => repositoryId === undefined ? [] : [{ trigger, repositoryId }]);
    const sep3415 = saved.flatMap(({ trigger }) => {
        const request = readManagedSep3415WebhookRequest(trigger, params.accountMode);
        return request ? [request] : [];
    });
    const publicBaseUrl = params.publicBaseUrl ?? (sep3415.length > 0 ? await readWebhookAddress(params.request) : null);
    const githubSaves = await Promise.all(github.map(async ({ trigger, repositoryId }) => {
        const { observation, ...result } = await registerManagedPluginWebhookForEndpoint({
            accountId, automationId: automation.id, triggerId: trigger.id, triggerRevision: trigger.revision,
            repositoryId, publicBaseUrl, forward,
        });
        return { triggerId: trigger.id, result, observation };
    }));
    const subscriptions = await Promise.all(sep3415.map(request => registerManagedSep3415Webhook({ accountId, request, publicBaseUrl, forward })));
    const changed = new Map([...githubSaves, ...subscriptions].flatMap(result => {
        const triggerId: string = result.triggerId;
        return 'observation' in result && result.observation ? [[triggerId, result.observation] as const] : [];
    }));
    return {
        automation: changed.size === 0 ? automation : {
            ...automation,
            triggers: automation.triggers.map(trigger => {
                const observation = changed.get(trigger.id);
                return observation ? { ...trigger, ...observation } : trigger;
            }),
        },
        webhookSaves: {
            ...(githubSaves.length > 0 ? { managedGithubRepositoryHooks: githubSaves.map(({ triggerId, result }) => ({ triggerId, result })) } : {}),
            ...(subscriptions.length > 0 ? { managedSep3415Webhooks: subscriptions.map(({ triggerId, result }) => ({ triggerId, result })) } : {}),
        },
    };
}
