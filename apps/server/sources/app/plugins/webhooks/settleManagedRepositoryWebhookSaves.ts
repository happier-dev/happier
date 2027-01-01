import { readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { AutomationTriggerDefinition } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { readManagedGithubRepositoryEventV1, readManagedGithubWebhookHomeUrlV1 } from '@happier-dev/protocol/automations/event-setup-result';

import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import type { AutomationListItem } from '@/app/automations/automationTypes';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { projectHomeIngressReachability } from '@/app/home/reachability/homeReachability';
import { resolveInferredPublicServerAccess } from '@/app/integrations/publicUrl/publicServerUrlInference';
import { db } from '@/storage/db';

import { removeUnusedManagedRepositoryWebhook } from './removeUnusedManagedRepositoryWebhook';
import { registerManagedPluginWebhookForEndpoint } from './registerManagedPluginWebhookForEndpoint';
import { readManagedSep3415WebhookRequest, registerManagedSep3415Webhook, requestsManagedSep3415Webhook } from './registerManagedSep3415Webhook';

export async function readWebhookAddress(request: object) {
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
    const sep3415Requests = saved.flatMap(({ trigger }) => {
        const request = readManagedSep3415WebhookRequest(trigger, params.accountMode);
        return request ? [request] : [];
    });
    const encryptedEndpointIds = sep3415Requests.flatMap(request => request.mode === 'e2ee' ? [request.existingEndpointId] : []);
    // The App's signed permission registers an encrypted endpoint staged without a Home credential.
    const homeOwnedEndpoints = new Set(encryptedEndpointIds.length === 0 ? [] : (await db.pluginWebhookEndpoint.findMany({
        where: { accountId, id: { in: encryptedEndpointIds }, route: { currentCredentialId: { not: null } } },
        select: { id: true },
    })).map(endpoint => endpoint.id));
    const sep3415 = sep3415Requests.filter(request => request.mode === 'plain' || homeOwnedEndpoints.has(request.existingEndpointId));
    const publicBaseUrl = params.publicBaseUrl ?? (sep3415.length > 0 ? await readWebhookAddress(params.request) : null);
    const githubSaves = await Promise.all(github.map(async ({ trigger, repositoryId }) => {
        const { observation, ...result } = await registerManagedPluginWebhookForEndpoint({
            accountId, automationId: automation.id, triggerId: trigger.id, triggerRevision: trigger.revision,
            repositoryId, publicBaseUrl, forward,
        });
        return { triggerId: trigger.id, result, observation };
    }));
    const subscriptions = await Promise.all(sep3415.map(request => registerManagedSep3415Webhook({ accountId, request, publicBaseUrl, forward })));
    const privateHome = params.accountMode === 'e2ee' && Boolean(readPrivateDeploymentBrokerOrigin());
    const disabled = privateHome ? (automation.enabled ? saved.map(({ trigger }) => trigger) : automation.triggers)
        .filter(trigger => (!automation.enabled || !trigger.enabled) && trigger.webhookEndpointId
            && trigger.eventPluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1) : [];
    const suspensions = await Promise.all(disabled.map(async trigger => {
        const result = await removeUnusedManagedRepositoryWebhook({ accountId, consumer: trigger, forward, suspend: true });
        return result.kind === 'unavailable' ? [{ triggerId: trigger.id, result }] : [];
    }));
    const managedSep3415Webhooks = [
        ...subscriptions.map(({ triggerId, result }) => ({ triggerId, result })),
        ...suspensions.flat(),
    ];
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
            ...(managedSep3415Webhooks.length > 0 ? { managedSep3415Webhooks } : {}),
        },
    };
}
