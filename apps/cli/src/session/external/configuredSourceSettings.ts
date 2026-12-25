import { createHash } from 'node:crypto';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { configuredExternalSessionSourceSettingsKeys } from '@happier-dev/protocol/plugins/backendExternalSessionSourceInstances';
import { resolveAgentAccountSettingsApplicationContext, type AgentPluginAccountSettingsSource } from '@/plugins/runtime/agentPluginSettings';
import { subscribePluginAccountSettingsWatchInvalidation } from '@/plugins/runtime/context/pluginAccountSettingsChangeBroker';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { subscribeActiveAccountSettingsKeys } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ConfiguredExternalSessionSourceAgentContribution } from './configuredSourceMaterializer';

type SettingsRegistry = Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'createPluginSettingsService'>;
export type ConfiguredExternalSessionSettings = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

function settingsKeys(agent: ConfiguredExternalSessionSourceAgentContribution): readonly string[] {
    return configuredExternalSessionSourceSettingsKeys(agent.richDefinition?.definition.surfaces?.externalSession.sources ?? []);
}

/** Project only the Account fields declared by each Agent's external sources. */
export async function readConfiguredExternalSessionSettings(input: Readonly<{
    agents: readonly ConfiguredExternalSessionSourceAgentContribution[];
    registry: SettingsRegistry;
    source?: AgentPluginAccountSettingsSource;
    readAmbientReleasedSettings?(): Readonly<Record<string, unknown>> | null;
    signal?: AbortSignal;
}>): Promise<ConfiguredExternalSessionSettings> {
    const results = await Promise.all(input.agents.flatMap(agent => {
        const identity = agent.identity;
        const keys = settingsKeys(agent);
        if (!identity || keys.length === 0) return [];
        return [resolveAgentAccountSettingsApplicationContext({
            registry: input.registry, identity, releasedAccountKeys: keys, signal: input.signal,
            requireReadableAccountRecord: true,
            ...(input.source ? { source: input.source, allowNativeAccountState: false } : { mode: 'ambient' as const, readReleasedAccountSettings: input.readAmbientReleasedSettings }),
        }).then(context => {
            const account = context?.pluginSettings?.account ?? context?.releasedAccountValues;
            const values = Object.fromEntries(keys.flatMap(key => {
                const value = account?.[key];
                return value === undefined ? [] : [[key, value]];
            }));
            return [agent.id, values] as const;
        })];
    }));
    return new Map(results);
}

export function configuredExternalSessionSettingsRevision(settings: ConfiguredExternalSessionSettings): string {
    return createHash('sha256').update(createCanonicalJsonSigningInput(Object.fromEntries(settings))).digest('hex');
}

/** A record hint is a request to re-read, not a source revision. */
export function subscribeConfiguredExternalSessionSettings(input: Readonly<{
    readAgents(): readonly ConfiguredExternalSessionSourceAgentContribution[];
    readSettings(signal: AbortSignal): Promise<ConfiguredExternalSessionSettings>;
    onChange(revision: string): void;
}>) {
    const lifetime = new AbortController();
    let revision = configuredExternalSessionSettingsRevision(new Map());
    let pending = Promise.resolve();
    let sourcesChanged = false;
    const observe = (settings: ConfiguredExternalSessionSettings) => {
        revision = configuredExternalSessionSettingsRevision(settings);
    };
    const refresh = () => {
        pending = pending.then(async () => {
            if (lifetime.signal.aborted) return;
            const settings = await input.readSettings(lifetime.signal);
            if (lifetime.signal.aborted) return;
            const next = configuredExternalSessionSettingsRevision(settings);
            if (next === revision && !sourcesChanged) return;
            sourcesChanged = false;
            revision = next;
            input.onChange(next);
        }).catch(() => {
            // The next owner hint can retry a failed read, while the admitted revision remains current.
            if (!sourcesChanged || lifetime.signal.aborted) return;
            sourcesChanged = false;
            input.onChange(revision);
        });
    };
    const unsubscribePlugin = subscribePluginAccountSettingsWatchInvalidation(hint => {
        if (input.readAgents().some(agent => agent.identity && settingsKeys(agent).length > 0
            && (hint.kind === 'full' || hint.pluginId === agent.identity.pluginId))) refresh();
    });
    const unsubscribeReleased = subscribeActiveAccountSettingsKeys(
        () => ({ rawSettings: input.readAgents().flatMap(settingsKeys) }),
        refresh,
    );
    return {
        observe,
        /** The sources changed for another reason than these settings: one notice covers both. */
        noteSourcesChanged() { sourcesChanged = true; refresh(); },
        dispose() { lifetime.abort(); unsubscribePlugin(); unsubscribeReleased(); },
    };
}
