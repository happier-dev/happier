import * as React from 'react';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { useAppShellPluginUiDeclarationSources } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { MARKETPLACE_CAPABILITY_REQUEST } from '@/components/settings/plugins/model/usePluginMachineDetails';
import { readInstalledPlugins } from '@/components/settings/plugins/model/pluginMarketplaceModel';
import { useMachineCapabilitiesCache } from '@/hooks/server/useMachineCapabilitiesCache';
import { useDisabledAccountPluginIds, usePluginAccountUiProjectionInputs } from '@/sync/domains/plugins/availability/projection';
import { createPluginProjectedActionReviewResolver, resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import { usePluginLocalizedTextResolver, type PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readBundledPluginName, resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import type { useWorkflowActionCatalog } from './useWorkflowActionCatalog';
import type { WorkflowActionSpec } from './workflowActionCatalog';

const NO_PLUGINS: readonly string[] = Object.freeze([]);

/**
 * What the catalog can say about one saved Action. Only a catalog that was read for it may say `notInCatalog`: without a
 * computer nobody has looked at the plugins' Actions, and a plugin that is off offers none.
 */
export type AuthoredWorkflowActionState =
    | 'known' | 'loading' | 'failed' | 'unavailable' | 'needsComputer' | 'computerUnreachable' | 'pluginOff' | 'notInCatalog';

export type AuthoredWorkflowAction = Readonly<{
    state: AuthoredWorkflowActionState;
    /** The Action with its fields; null in every state but `known`. */
    spec: WorkflowActionSpec | null;
    /** The name its plugin declares, also while its fields are not known. */
    title: string | null;
    plugin: Readonly<{ id: string; name: string | null }> | null;
    /** The Home whose Account answers for the plugin. */
    serverId: string | null;
}>;

/** A plugin Action as the App itself carries it: what its plugin declares, without the fields a computer derives from its schema. */
function readCarriedActionSpec(actionId: string, identity: PluginContributionIdentityV1, projection: PluginUiProjectionModel | null,
    localize: PluginLocalizedTextResolver, pluginName: string | null): WorkflowActionSpec | null {
    const presentation = createPluginProjectedActionReviewResolver(projection)(identity);
    if (!presentation) return null;
    const resolved = resolvePluginProjectedActionPresentation({ pluginId: identity.pluginId, presentation, projection, localize });
    return { id: actionId, title: resolved.title,
        plugin: { id: identity.pluginId, title: pluginName ?? t('workflows.plugins.fromPlugins') },
        ...(resolved.description === null ? {} : { description: resolved.description }),
        ...(resolved.inputHints === null ? {} : { inputHints: resolved.inputHints }) };
}

/** Whether the fields show everything the step already holds, so none of it would be left out or read as a raw key. */
function showsWholeInput(spec: WorkflowActionSpec | null, input: Readonly<Record<string, unknown>>): boolean {
    const fields = spec?.inputHints?.fields ?? [];
    return fields.length > 0 && Object.keys(input).every(key => fields.some(({ path }) => path === key || path.startsWith(`${key}.`)));
}

/**
 * One saved Action, read against the catalog its surface offers (`offered`: that catalog's own entry for it). A plugin
 * Action nobody offers here keeps the words the App carries for it and says what is missing.
 */
export function useAuthoredWorkflowAction({ catalog, actionId, input, offered }: Readonly<{
    catalog: Pick<ReturnType<typeof useWorkflowActionCatalog>, 'pluginIdsOff' | 'phase' | 'computerUnreachable' | 'machineId' | 'sessionId' | 'serverId'>;
    actionId: string | null;
    input: Readonly<Record<string, unknown>>;
    offered: WorkflowActionSpec | null;
}>): AuthoredWorkflowAction {
    const identity = React.useMemo(() => actionId === null ? null : parseQualifiedPluginActionId(actionId), [actionId]);
    const pluginId = identity?.pluginId ?? null;
    const missing = pluginId !== null && offered === null;
    const active = useActiveServerAccountScopeLifetime(missing && !catalog.serverId);
    const serverId = catalog.serverId ?? active?.scope.serverId ?? null;
    const { binding } = useServerCredentialAccountScopeBinding(missing ? serverId : null);
    const scope = binding?.scope ?? null;
    const declarations = useAppShellPluginUiDeclarationSources();
    const shellProjection = missing && (!declarations.accountLifetime || areServerAccountScopesEqual(declarations.accountLifetime.scope, scope))
        ? declarations.projection : null;
    // A computer's own copy of the plugin can come without its Actions' words; the Account's copy still has them.
    const shellNamesIt = identity !== null && createPluginProjectedActionReviewResolver(shellProjection)(identity) !== undefined;
    const accountProjection = usePluginAccountUiProjectionInputs(scope, { enabled: missing && !shellNamesIt, observeOnly: true })
        ?.accountUiProjection ?? null;
    const projection = shellNamesIt ? shellProjection : accountProjection ?? shellProjection;
    const localize = usePluginLocalizedTextResolver({ projection, enabled: missing });
    const pluginIds = React.useMemo(() => missing ? [pluginId] : NO_PLUGINS, [missing, pluginId]);
    // No computer answers for the plugin: none is chosen, or the chosen one can't be reached.
    const noComputer = !catalog.machineId || catalog.computerUnreachable;
    const settled = catalog.phase === 'ready' || noComputer;
    const off = useDisabledAccountPluginIds(scope, pluginIds, missing && settled).length > 0;
    // On for the Account while the computer's own answer still calls it off: that computer has not taken it up yet, unless
    // it keeps the plugin off itself. Only its plugin settings tell the two apart, so they are read in this case alone.
    const offThere = missing && !off && !noComputer && catalog.phase === 'ready' && catalog.pluginIdsOff.includes(pluginId);
    const { state: computerPlugins } = useMachineCapabilitiesCache({ machineId: offThere ? catalog.machineId : null, serverId,
        enabled: offThere, staleMs: 0, request: MARKETPLACE_CAPABILITY_REQUEST });
    const catchingUp = React.useMemo(() => {
        if (!offThere) return false;
        const there = readInstalledPlugins(computerPlugins).find(plugin => plugin.pluginId === pluginId);
        return there?.machineEnabled !== false && there?.organizationPolicy?.rule !== 'blocked';
    }, [computerPlugins, offThere, pluginId]);
    return React.useMemo((): AuthoredWorkflowAction => {
        if (offered !== null || actionId === null || identity === null) {
            return { spec: offered, title: offered?.title ?? null, plugin: null, serverId, state: offered !== null ? 'known'
                : catalog.phase === 'ready' ? 'notInCatalog' : catalog.phase === 'error' ? 'failed'
                : catalog.phase === 'loading' ? 'loading' : 'unavailable' };
        }
        const name = readBundledPluginName(identity.pluginId) ?? resolveInstalledPluginText(identity.pluginId, 'displayName',
            projection?.installedPackagesById[identity.pluginId]?.displayName) ?? null;
        const carried = readCarriedActionSpec(actionId, identity, projection, localize, name);
        const shared = { title: carried?.title ?? null, plugin: { id: identity.pluginId, name }, serverId };
        if (off) return { ...shared, spec: null, state: 'pluginOff' };
        if (noComputer && showsWholeInput(carried, input)) return { ...shared, spec: carried, state: 'known' };
        if (catalog.computerUnreachable) return { ...shared, spec: null, state: 'computerUnreachable' };
        if (catalog.phase === 'error') return { ...shared, spec: null, state: 'failed' };
        if (catalog.phase === 'loading') return { ...shared, spec: null, state: 'loading' };
        if (catalog.phase !== 'ready' || (!catalog.machineId && catalog.sessionId)) return { ...shared, spec: null, state: 'unavailable' };
        return { ...shared, spec: null, state: !catalog.machineId ? 'needsComputer' : catchingUp ? 'loading' : 'notInCatalog' };
    }, [actionId, catchingUp, catalog.computerUnreachable, catalog.machineId, catalog.phase, catalog.sessionId, identity, input, localize, noComputer, off, offered, projection, serverId]);
}
