import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { HttpService } from '@happier-dev/cli-common/plugins/http';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { BrokerEntryHeaderV1, BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { OIDC_BROKER_PLUGIN_ID } from '@happier-dev/protocol/identity/oidcBrokerV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import type { BrokerHostedOperation, HostedBrokerContribution } from '@/app/deployments/privateBroker/privateBrokerJobs';
import { openServerPluginWebSocket } from '@/app/net/openServerPluginWebSocket';
import { createBrokerPersonalSessionCredential, type BrokerPersonalSessionCredentialRequest } from '@/app/deployments/privateBroker/privateBrokerPersonalSessionCredential';
import { warn } from '@/utils/logging/log';
import { redactServerLogValue } from '@/utils/logging/redactServerLogValue';
import {
    GITHUB_MANAGED_APP_BROKER_PLUGIN_ID,
    GITHUB_MANAGED_APP_BROKER_OPERATIONS,
    GITHUB_MANAGED_APP_BROKER_OAUTH,
} from '@/app/integrations/github/githubScopedAppActionIds';

import { hostedBrokerPluginImports } from './hostedBrokerPluginImports';

export type BundledHostedBrokerContribution = Omit<HostedBrokerContribution, 'operations'> & Readonly<{
    operations: readonly Omit<BrokerHostedOperation, 'authenticationModeIds'>[];
}>;

type Declaration = Readonly<{
    actions: Readonly<Record<string, Pick<BrokerHostedOperation, 'effect' | 'authenticationModeIds'>>>;
    oauth: Readonly<Record<string, readonly string[]>>;
    operatorApp?: string;
    load: () => Promise<
        | { hostedBrokerContribution: BundledHostedBrokerContribution }
        | { createHostedBrokerContribution(settings: OperatorAppSettings, host: OperatorAppHost): BundledHostedBrokerContribution }
    >;
}>;

type OperatorAppSettings = Readonly<Record<string, string>>;
type OperatorAppHost = Readonly<{
    oauthRequest: typeof createHostedBrokerProviderFetch;
    openWebSocket: HttpService['openWebSocket'];
    reportUnavailable(reason: string): void;
}>;
export type HostedBrokerOperatorOptions = Readonly<{
    operatorApps?: Readonly<Record<string, OperatorAppSettings>>;
    openOperatorWebSocket?: HttpService['openWebSocket'];
}>;

/** What this transport reads of a request. It fits both the platform's fetch and an OpenID client's own fetch type. */
type HostedBrokerProviderFetch = (url: string | URL | Request, init?: Readonly<{
    method?: string;
    headers?: RequestInit['headers'];
    body?: string | object | null;
    signal?: AbortSignal | null;
}>) => Promise<Response>;

/** Adapt the native exchanges to the Broker's shared HTTP transport. */
export function createHostedBrokerProviderFetch(http: Pick<HttpService, 'request'>, signal: AbortSignal): HostedBrokerProviderFetch {
    return async (url, init) => {
        const headers = new Headers(init?.headers);
        const { method, body } = init ?? {};
        if ((method !== undefined && method !== 'GET' && method !== 'POST')
            || (body != null && typeof body !== 'string' && !(body instanceof URLSearchParams))) {
            throw new PluginError({ code: 'installation_conflict' });
        }
        const response = await http.request({
            url: String(url), method,
            headers: Object.fromEntries(headers),
            ...(body == null ? {} : { body: Buffer.from(body.toString(), 'utf8') }), redirect: 'error',
        }, { signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
        return new Response(response.status === 204 ? null : Buffer.from(response.body),
            { status: response.status, headers: response.headers });
    };
}

type CredentialMode = Pick<BrokerEntryHeaderV1, 'ref' | 'authenticationModeId'>;
const bundled: Readonly<Record<string, Declaration>> = {
    ...hostedBrokerPluginImports,
    [OIDC_BROKER_PLUGIN_ID]: {
        actions: {},
        oauth: {},
        load: () => import('@/app/oauth/providers/oidc/oidcHostedBroker'),
    },
    [GITHUB_MANAGED_APP_BROKER_PLUGIN_ID]: {
        actions: {
            ...hostedBrokerPluginImports[GITHUB_MANAGED_APP_BROKER_PLUGIN_ID].actions,
            ...GITHUB_MANAGED_APP_BROKER_OPERATIONS,
        },
        oauth: {
            ...hostedBrokerPluginImports[GITHUB_MANAGED_APP_BROKER_PLUGIN_ID].oauth,
            ...GITHUB_MANAGED_APP_BROKER_OAUTH,
        },
        load: () => import('@/app/integrations/github/githubScopedApp'),
    },
};

/** Resolve a cold declaration by its qualified identity before loading its implementation. */
export function readHostedBrokerContributions(configured: readonly HostedBrokerContribution[], options: HostedBrokerOperatorOptions = {}) {
    const plugins = new Map<string, HostedBrokerContribution>();
    const operations = new Map<string, { plugin: HostedBrokerContribution; operation: BrokerHostedOperation }>();
    for (const plugin of configured) {
        if (plugins.has(plugin.pluginId) || Object.hasOwn(bundled, plugin.pluginId)) throw new Error('Duplicate hosted Broker plugin');
        plugins.set(plugin.pluginId, plugin);
        for (const operation of plugin.operations) {
            if (parseQualifiedPluginActionId(operation.actionId)?.pluginId !== plugin.pluginId || operations.has(operation.actionId)) {
                throw new Error('Invalid hosted Broker Action declaration');
            }
            operations.set(operation.actionId, { plugin, operation });
        }
    }

    const reportedLoadFailures = new Set<string>();
    const loaded = new Map<string, Promise<BundledHostedBrokerContribution | undefined>>();
    const readOperatorSettings = (pluginId: string) => Object.hasOwn(options.operatorApps ?? {}, pluginId)
        ? options.operatorApps?.[pluginId] : undefined;

    function readDeclaration(pluginId: string) {
        const entry = Object.hasOwn(bundled, pluginId) ? bundled[pluginId] : undefined;
        return entry?.operatorApp === undefined || readOperatorSettings(pluginId) ? entry : undefined;
    }

    async function readBundled<T>(pluginId: string, entry: Declaration, read: (plugin: BundledHostedBrokerContribution) => T) {
        let plugin = loaded.get(pluginId);
        if (!plugin) {
            plugin = loadBundled(pluginId, entry);
            loaded.set(pluginId, plugin);
        }
        const contribution = await plugin;
        if (contribution) return read(contribution);
    }

    async function loadBundled(pluginId: string, entry: Declaration) {
        try {
            const module = await entry.load();
            const settings = readOperatorSettings(pluginId);
            const plugin = 'hostedBrokerContribution' in module ? module.hostedBrokerContribution
                : settings && module.createHostedBrokerContribution(settings, {
                    oauthRequest: createHostedBrokerProviderFetch,
                    openWebSocket: options.openOperatorWebSocket ?? openServerPluginWebSocket,
                    reportUnavailable: reason => warn({ pluginId, reason }, 'Hosted Broker stream unavailable'),
                });
            if (plugin?.pluginId === pluginId) return plugin;
        } catch (cause) {
            // Preserve lazy-load recovery on a later invocation.
            loaded.delete(pluginId);
            if (reportedLoadFailures.has(pluginId)) return;
            reportedLoadFailures.add(pluginId);
            warn(redactServerLogValue({
                pluginId,
                errorClass: cause instanceof Error ? cause.name : 'UnknownError',
                errorMessage: cause instanceof Error ? cause.message : 'Bundled plugin rejected without an Error',
            }, cause), 'Hosted Broker contribution unavailable');
        }
    }

    function readBundledAction(actionId: string) {
        const action = parseQualifiedPluginActionId(actionId);
        if (!action) return;
        const entry = readDeclaration(action.pluginId);
        if (entry && Object.hasOwn(entry.actions, action.localId)) return { action, entry, declaration: entry.actions[action.localId] };
    }

    function readOAuthOwner({ ref, authenticationModeId }: CredentialMode) {
        if (!('service' in ref)) return;
        const { pluginId, localId } = ref.service;
        const configuredMode = plugins.get(pluginId)?.readOAuth?.(localId, authenticationModeId);
        if (configuredMode) return { configuredMode };
        const entry = readDeclaration(pluginId);
        if (entry && Object.hasOwn(entry.oauth, localId) && entry.oauth[localId]?.includes(authenticationModeId)) {
            return { entry, pluginId, localId, authenticationModeId };
        }
    }

    return {
        plugins,
        operatorAppFacts: [
            ...configured.flatMap(({ pluginId, operatorApp }) => operatorApp ? [{ pluginId, localId: operatorApp.localId }] : []),
            ...Object.keys(bundled).flatMap(pluginId => {
                const localId = readDeclaration(pluginId)?.operatorApp;
                return localId ? [{ pluginId, localId }] : [];
            }),
        ],
        readStream({ pluginId, localId }: PluginContributionIdentityV1) {
            const configuredApp = plugins.get(pluginId)?.operatorApp;
            if (configuredApp?.localId === localId) return configuredApp.stream;
            const entry = readDeclaration(pluginId);
            if (entry?.operatorApp === localId) {
                return readBundled(pluginId, entry, plugin => plugin.operatorApp?.stream);
            }
        },
        supportsWrite: (actionId: string) =>
            (operations.get(actionId)?.operation.effect ?? readBundledAction(actionId)?.declaration?.effect) === 'write',
        isOAuth: (scope: CredentialMode) => Boolean(readOAuthOwner(scope)),
        async readOAuth(scope: CredentialMode) {
            let owner;
            try {
                owner = readOAuthOwner(scope);
            } catch {
                return;
            }
            if (!owner) return;
            if ('configuredMode' in owner) return owner.configuredMode;
            return readBundled(owner.pluginId, owner.entry, plugin =>
                plugin.readOAuth?.(owner.localId, owner.authenticationModeId));
        },
        async readRepositoryWebhookProjector({ pluginId, localId }: PluginContributionIdentityV1, kind: string) {
            const read = ({ operations }: BundledHostedBrokerContribution) => operations.find(({ repositoryWebhook }) =>
                repositoryWebhook?.contributionLocalId === localId
                && (repositoryWebhook.verifierKind === kind || repositoryWebhook.homeTokenVerifierKind === kind)
            )?.repositoryWebhook?.projectEvent;
            const configured = plugins.get(pluginId);
            if (configured) return read(configured);
            const entry = readDeclaration(pluginId);
            if (entry) return readBundled(pluginId, entry, read);
        },
        async readCredentialLifecycle({ ref, authenticationModeId }: CredentialMode) {
            if (!('service' in ref)) return;
            const { pluginId, localId } = ref.service;
            const read = (plugin: BundledHostedBrokerContribution) => plugin.readCredentialLifecycle?.(localId, authenticationModeId);
            const configured = plugins.get(pluginId);
            if (configured) return read(configured);
            const entry = readDeclaration(pluginId);
            if (entry) return readBundled(pluginId, entry, read);
        },
        async readPersonalSessionCredential(input: BrokerPersonalSessionCredentialRequest) {
            const { ref } = input.row.scope;
            if (!('service' in ref)) return;
            const { pluginId } = ref.service;
            const read = ({ connectedAccounts }: BundledHostedBrokerContribution) =>
                connectedAccounts && createBrokerPersonalSessionCredential(connectedAccounts, input);
            const configured = plugins.get(pluginId);
            if (configured) return read(configured);
            const entry = readDeclaration(pluginId);
            if (entry) return readBundled(pluginId, entry, read);
        },
        async readSignIn(actionId: BrokerPressV1['actionId']) {
            const action = parseQualifiedPluginActionId(actionId);
            if (!action) return;
            const read = (plugin: BundledHostedBrokerContribution) => plugin.signIn?.find(mode => mode.actionId === actionId);
            const configuredPlugin = plugins.get(action.pluginId);
            if (configuredPlugin) return read(configuredPlugin);
            const entry = readDeclaration(action.pluginId);
            if (entry) return readBundled(action.pluginId, entry, read);
        },
        async readAction(actionId: BrokerPressV1['actionId']) {
            const configuredAction = operations.get(actionId);
            if (configuredAction) return configuredAction;
            const selected = readBundledAction(actionId);
            if (!selected?.declaration) return;
            const { effect, authenticationModeIds } = selected.declaration;
            return readBundled(selected.action.pluginId, selected.entry, plugin => {
                const operation = plugin.operations.find(operation => operation.actionId === actionId && operation.effect === effect);
                if (operation) return { plugin, operation: { ...operation, authenticationModeIds } };
            });
        },
    };
}
