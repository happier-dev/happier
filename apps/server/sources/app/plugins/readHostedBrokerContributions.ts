import type { BrokerEntryHeaderV1, BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import type { BrokerHostedOperation, HostedBrokerContribution } from '@/app/deployments/privateBroker/privateBrokerJobs';
import { warn } from '@/utils/logging/log';
import { redactServerLogValue } from '@/utils/logging/redactServerLogValue';
import { hostedBrokerPluginImports } from './hostedBrokerPluginImports';

type Declaration = Readonly<{
    actions: Readonly<Record<string, 'read' | 'write'>>;
    oauth: Readonly<Record<string, readonly string[]>>;
    load: () => Promise<{ hostedBrokerContribution: HostedBrokerContribution }>;
}>;

type CredentialMode = Pick<BrokerEntryHeaderV1, 'ref' | 'authenticationModeId'>;
const bundled: Readonly<Record<string, Declaration>> = hostedBrokerPluginImports;

/** Resolve a cold declaration by its qualified identity before loading its implementation. */
export function readHostedBrokerContributions(configured: readonly HostedBrokerContribution[]) {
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

    async function readBundled<T>(pluginId: string, entry: Declaration, read: (plugin: HostedBrokerContribution) => T) {
        try {
            const { hostedBrokerContribution: plugin } = await entry.load();
            if (plugin.pluginId === pluginId) return read(plugin);
        } catch (cause) {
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
        if (!action || !Object.hasOwn(bundled, action.pluginId)) return;
        const entry = bundled[action.pluginId]!;
        if (Object.hasOwn(entry.actions, action.localId)) return { action, entry, effect: entry.actions[action.localId] };
    }

    function readOAuthOwner({ ref, authenticationModeId }: CredentialMode) {
        if (!('service' in ref)) return;
        const { pluginId, localId } = ref.service;
        const configuredMode = plugins.get(pluginId)?.readOAuth?.(localId, authenticationModeId);
        if (configuredMode) return { configuredMode };
        const entry = Object.hasOwn(bundled, pluginId) ? bundled[pluginId] : undefined;
        if (entry && Object.hasOwn(entry.oauth, localId) && entry.oauth[localId]?.includes(authenticationModeId)) {
            return { entry, pluginId, localId, authenticationModeId };
        }
    }

    return {
        plugins,
        supportsWrite: (actionId: string) =>
            (operations.get(actionId)?.operation.effect ?? readBundledAction(actionId)?.effect) === 'write',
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
        async readAction(actionId: BrokerPressV1['actionId']) {
            const configuredAction = operations.get(actionId);
            if (configuredAction) return configuredAction;
            const selected = readBundledAction(actionId);
            if (!selected) return;
            return readBundled(selected.action.pluginId, selected.entry, plugin => {
                const operation = plugin.operations.find(operation => operation.actionId === actionId && operation.effect === selected.effect);
                if (operation) return { plugin, operation };
            });
        },
    };
}
