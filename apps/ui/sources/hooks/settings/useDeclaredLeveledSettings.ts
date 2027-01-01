import * as React from 'react';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useEnabledAgentIds } from '@/agents/hooks/useEnabledAgentIds';
import { BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { declaredLeveledSettings, type DeclaredLeveledSetting, type LeveledSettingOwner } from '@/components/settings/levels/declaredLeveledSettings';
import { resolvePluginSettingsTitle } from '@/components/settings/plugins/model/pluginMarketplaceModel';
import { readPluginAccountAvailability, usePluginAccountUiProjectionInputs } from '@/sync/domains/plugins/availability/projection';
import { projectAccountDeclaredPluginSettingsGroups, projectBundledAgentAccountSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { usePreferredLanguage } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * What is known about the plugin a stored choice belongs to. `app`: this app brings its settings itself, so one it
 * doesn't know is newer than the app. `installed`: its current release is read. `away`: it isn't there for this person.
 */
export type LeveledSettingPlugin = Readonly<{ state: 'app' | 'installed' | 'away' | 'pending'; name: string | null }>;

type BundledAgent = readonly [agentId: string, declaration: NonNullable<typeof BUNDLED_CANONICAL_AGENT_DECLARATIONS[keyof typeof BUNDLED_CANONICAL_AGENT_DECLARATIONS]>];
const BUNDLED_AGENTS: readonly BundledAgent[] = Object.entries(BUNDLED_CANONICAL_AGENT_DECLARATIONS);

const hasLeveledField = (settings: readonly Readonly<{ fields: readonly Readonly<{ levels?: unknown }>[] }>[] | undefined): boolean =>
    settings?.some(({ fields }) => fields.some(field => field.levels)) === true;

function agentOwner(identity: Readonly<{ pluginId: string; localId: string }>, pluginName: string): LeveledSettingOwner {
    const bundled = BUNDLED_AGENTS.find(([, { identity: known }]) => known.pluginId === identity.pluginId && known.localId === identity.localId);
    return { kind: 'agent', key: `agent:${identity.pluginId}/${identity.localId}`, name: bundled ? resolveAgentCatalogTitle(bundled[0]) : pluginName };
}

/** The settings one release declares for several places, for itself and for each Agent it names. */
function releaseSettings(declaration: PluginPortableReleaseManifestV1, localize: Parameters<typeof declaredLeveledSettings>[2]): readonly DeclaredLeveledSetting[] {
    const { id: pluginId, contributes: { settings } } = declaration;
    if (!hasLeveledField(settings)) return [];
    const name = resolvePluginSettingsTitle(pluginId, declaration.displayName);
    const agents = new Map((settings ?? []).flatMap(({ target }) => {
        if (target.kind !== 'agent') return [];
        const identity = qualifyPluginContributionReferenceV1(target.agent, pluginId);
        return [[`${identity.pluginId}/${identity.localId}`, identity] as const];
    }));
    return [
        ...declaredLeveledSettings(projectAccountDeclaredPluginSettingsGroups({ pluginId, declaration }), { kind: 'plugin', key: `plugin:${pluginId}`, name }, localize),
        ...[...agents.values()].flatMap(targetAgent => declaredLeveledSettings(
            projectAccountDeclaredPluginSettingsGroups({ pluginId, declaration, targetAgent }), agentOwner(targetAgent, name), localize)),
    ];
}

/**
 * The settings that Agents and installed plugins of one Home declare for several places. `storedPluginIds` are the
 * plugins a place holds choices of: an Agent somebody switched off still shows them, and their releases are asked for.
 * `everyPlugin` asks for the releases of all installed plugins with such settings, for a page that offers them to choose.
 */
export function useDeclaredLeveledSettings(serverId: string | null, storedPluginIds: readonly string[], everyPlugin = false): Readonly<{
    settings: readonly DeclaredLeveledSetting[];
    plugin: (pluginId: string) => LeveledSettingPlugin;
}> {
    const localize = useProjectedPluginLocalizedTextResolver();
    const language = usePreferredLanguage();
    const enabledAgentIds = useEnabledAgentIds();
    const resolution = useServerCredentialAccountScopeResolution(serverId);
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const inputs = usePluginAccountUiProjectionInputs(scope, { addressedCensus: true });
    const installed = inputs?.installedPlugins;
    const storedKey = storedPluginIds.join('\n');

    React.useEffect(() => {
        if (!scope || !installed || !storedKey) return;
        const reader = readPluginAccountAvailability(scope);
        for (const pluginId of storedKey.split('\n')) {
            const execution = reader.readCurrentAccountExecution(pluginId);
            if (execution.kind === 'unavailable' && execution.code === 'plugin_ui_declaration_pending') {
                fireAndForget(reader.ensureCurrentAccountExecution(pluginId), { tag: 'leveledSettings.declaration' });
            }
        }
    }, [installed, scope, storedKey]);

    const known = installed !== undefined;
    React.useEffect(() => {
        if (!everyPlugin || !scope || !known) return;
        fireAndForget(readPluginAccountAvailability(scope).ensureCurrentAccountExecutionDeclarations({ family: 'settings' }),
            { tag: 'leveledSettings.declarations' });
    }, [everyPlugin, known, scope]);

    return React.useMemo(() => {
        const stored = new Set(storedKey.split('\n'));
        const enabled = new Set<string>(enabledAgentIds);
        const settings = new Map<string, DeclaredLeveledSetting>();
        const add = (found: readonly DeclaredLeveledSetting[]) => {
            for (const setting of found) if (!settings.has(setting.id)) settings.set(setting.id, setting);
        };
        for (const [agentId, { identity, accountSettings }] of BUNDLED_AGENTS) {
            if (!hasLeveledField(accountSettings) || !enabled.has(agentId) && !stored.has(identity.pluginId)) continue;
            add(declaredLeveledSettings(projectBundledAgentAccountSettingsGroups({ pluginId: identity.pluginId, targetAgent: identity }),
                agentOwner(identity, resolveAgentCatalogTitle(agentId)), localize));
        }
        for (const { installations } of installed ?? []) {
            const release = installations.find(({ contributorDeclaration }) => contributorDeclaration)?.contributorDeclaration;
            if (release) add(releaseSettings(release, localize));
        }
        return {
            settings: [...settings.values()],
            plugin: (pluginId: string): LeveledSettingPlugin => {
                const agent = BUNDLED_AGENTS.find(([, { identity }]) => identity.pluginId === pluginId);
                if (agent) return { state: 'app', name: resolveAgentCatalogTitle(agent[0]) };
                const found = installed?.find(plugin => plugin.pluginId === pluginId);
                const release = found?.installations.find(({ declaration }) => declaration)?.declaration;
                const name = resolvePluginSettingsTitle(pluginId, release?.displayName, '') || null;
                if (!installed) return { state: 'pending', name };
                if (!found || found.installations.every(({ declarationState }) => declarationState === 'unavailable')) return { state: 'away', name };
                return { state: found.installations.some(({ contributorDeclaration }) => contributorDeclaration) ? 'installed' : 'pending', name };
            },
        };
    }, [enabledAgentIds, installed, language, localize, storedKey]);
}
