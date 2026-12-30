import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { findConnectedAccountRefForService } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { findMcpSignInGrant } from '@/components/settings/mcpServers/signIn/mcpSignInGrantView';
import { useMcpSignInGrantDiagnostics } from '@/components/settings/mcpServers/signIn/useMcpSignInGrantDiagnostics';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { getConnectedAccountAuthentication, getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useMachineField } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';

import { projectInstalledPluginSetup, readInstalledPluginSetupDeclarations, type InstalledPluginSetupRow } from './installedPluginSetup';
import { requiresPluginSettingSetup, type PluginSettingSetupObservation, type PublishPluginSettingSetup } from './pluginSettingSetupObservation';
import { installedPluginSetupDismissals, skipInstalledPluginSetupStep } from './installedPluginSetupDismissals';
import { buildPluginDetailRoute, type PluginsSurfaceHost } from './pluginsSurfaceRoutes';

/** The daemon declaration wins; the Account declaration is the same fallback in listing and detail. `demand` waits while a Machine is still being read. */
export function usePluginSetupSettingsDeclaration(pluginId: string, projection: PluginProjectionEntry | null,
    reader: PluginAccountAvailabilityReader | null, demand = true): PluginPortableReleaseManifestV1 | null {
    const scope = useActiveServerAccountScope();
    const current = React.useMemo(() => {
        if (projection || !pluginId || !reader) return null;
        const admission = reader.readCurrentSettingsDeclaration({ pluginId });
        return admission.kind === 'available' ? admission.declaration : null;
    }, [pluginId, projection, reader]);
    const [held, setHeld] = React.useState<Readonly<{ pluginId: string; scope: ServerAccountScope | null;
        declaration: PluginPortableReleaseManifestV1 }> | null>(null);
    if (current && held?.declaration !== current) setHeld({ pluginId, scope, declaration: current });
    // A change withdraws the Account's answer until it is read again (`undefined`); the page keeps what it said meanwhile.
    const declaration = current ?? (!projection && held?.pluginId === pluginId && areServerAccountScopesEqual(held.scope, scope)
        && reader?.readCurrentAccountIntent(pluginId) === undefined ? held.declaration : null);
    // A plugin that comes with the App brings its settings when asked, so an Account key needs no computer online.
    const wanted = demand && declaration === null && projection === null && pluginId !== '';
    React.useEffect(() => {
        const execution = wanted ? reader?.readCurrentAccountExecution(pluginId) : undefined;
        if (reader && execution?.kind === 'unavailable' && execution.code === 'plugin_ui_declaration_pending') {
            fireAndForget(reader.ensureCurrentAccountExecution(pluginId), { tag: 'pluginSetup.settingsDeclaration' });
        }
    }, [pluginId, reader, wanted]);
    return declaration;
}

/** Collect presence-only publications for the mounted Settings sources. Cleanup withdraws retired facts. */
export function usePluginSettingSetupObservations() {
    const [publications, setPublications] = React.useState<readonly (readonly PluginSettingSetupObservation[])[]>([]);
    const publish = React.useCallback<PublishPluginSettingSetup>((observations) => {
        setPublications(current => [...current, observations]);
        return () => setPublications(current => current.filter(entry => entry !== observations));
    }, []);
    const settings = React.useMemo(() => {
        const fields = new Map<string, PluginSettingSetupObservation>();
        for (const publication of publications) {
            for (const observation of publication) fields.set(observation.field.key, observation);
        }
        return [...fields.values()];
    }, [publications]);
    return { settings, publish };
}

/** Shared view model for an installed listing and detail. Opening a row invokes its owning surface. */
export function useInstalledPluginSetup(input: Readonly<{
    pluginId: string;
    host: PluginsSurfaceHost;
    projection: PluginProjectionV2 | null;
    machineId: string | null;
    serverId: string | null;
    settings: readonly PluginSettingSetupObservation[] | null;
    project?: QualifiedProjectKeyV1 | null;
    onRevealSetting?: (fieldId: string) => void;
}>) {
    const { pluginId, projection, machineId, serverId, host, settings, project, onRevealSetting } = input;
    const router = useRouter();
    const presented = useLayoutPresentationActive();
    const declarations = React.useMemo(() => readInstalledPluginSetupDeclarations(pluginId, projection), [pluginId, projection]);
    const needsConnections = declarations.connections.length > 0 || declarations.mcpServers.length > 0;
    const needsMachineSetup = declarations.recipes.length > 0;
    const hasSettingsSteps = settings?.some(({ field }) => requiresPluginSettingSetup(field)) === true;
    const lifetime = useActiveServerAccountScopeLifetime(needsConnections || needsMachineSetup || hasSettingsSteps);
    const canUseAccountFacts = lifetime !== null && (serverId === null
        || areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, serverId));
    const observeConnections = needsConnections && canUseAccountFacts;
    const connections = useStorage(state => {
        if (!observeConnections || !areServerAccountScopesEqual(state.profileScope, lifetime.scope)) return null;
        const profile = state.profile;
        return profile.id === lifetime.scope.accountId
            ? { profiles: profile.connectedAccountsV4, groups: profile.connectedAccountGroupsV4 }
            : null;
    }, observeConnections ? { profileScope: true, profile: ['id', 'connectedAccountsV4', 'connectedAccountGroupsV4'] } : {}, shallow);
    const observeAuthentication = observeConnections && declarations.connections.length > 0;
    const authenticationRevision = useAppShellPluginUiProjection(value => value.connectedAccountProjectionRevision, observeAuthentication);
    const profiles = connections?.profiles;
    const mcpGrants = React.useMemo(() => new Map(declarations.mcpServers.flatMap(server => {
        const grant = findMcpSignInGrant(profiles, server.id);
        return grant ? [[server.id, grant] as const] : [];
    })), [declarations.mcpServers, profiles]);
    const requestedGrants = React.useMemo(() => presented && mcpGrants.size > 0 ? [...mcpGrants.values()] : null,
        [mcpGrants, presented]);
    const mcpDiagnostics = useMcpSignInGrantDiagnostics(requestedGrants, requestedGrants ? lifetime?.scope : null);
    const machineSetup = useMachineField(machineId ?? '', 'daemonState', 'setup', {
        enabled: needsMachineSetup && machineId !== null && serverId !== null, serverId,
    });
    const dismissalKey = canUseAccountFacts ? serverAccountScopedResourceKey(lifetime.scope, pluginId) : null;
    const skippedStepIds = usePersistentUiStateValue(installedPluginSetupDismissals, dismissalKey);
    const setup = React.useMemo(() => {
        const registry = observeAuthentication ? getConnectedServiceRegistrySnapshot(lifetime.scope) : null;
        return projectInstalledPluginSetup({
            pluginId,
            projection,
            connections,
            resolveAuthentication: service => registry ? getConnectedAccountAuthentication(service, registry) : null,
            mcpGrants,
            mcpDiagnostics,
            settings,
            machineId,
            machineSetup: machineSetup ?? null,
            skippedStepIds,
        }, declarations);
    }, [authenticationRevision, observeAuthentication, lifetime, connections, declarations, pluginId, projection,
        mcpGrants, mcpDiagnostics, settings, machineId, machineSetup, skippedStepIds]);
    const skip = React.useCallback((row: InstalledPluginSetupRow) => {
        if (dismissalKey === null || lifetime?.isCurrent() !== true) return;
        skipInstalledPluginSetupStep(dismissalKey, row.id);
    }, [dismissalKey, lifetime]);
    const open = React.useCallback(async (row: InstalledPluginSetupRow, title: string, recipeMachineId?: string) => {
        if (lifetime?.isCurrent() !== true) return;
        switch (row.kind) {
            case 'connectedAccount': {
                if (!canUseAccountFacts) return;
                // This pending step has no usable account for the service.
                const account = findConnectedAccountRefForService(connections?.profiles ?? [], row.service);
                await presentConnectSheet({
                    scope: lifetime.scope,
                    service: row.service,
                    ...(account ? { intent: 'reconnect', account } : { intent: 'link' }),
                });
                return;
            }
            case 'mcpSignIn':
                if (canUseAccountFacts) router.push(mcpServerRoute(row.serverId) as never);
                return;
            case 'setting':
            case 'secret':
                if (onRevealSetting) onRevealSetting(row.fieldId);
                else router.push(buildPluginDetailRoute(host, pluginId, project, row.fieldId,
                    machineId && serverId ? { machineId, serverId } : null));
                return;
            case 'machineRecipe':
                if (canUseAccountFacts) {
                    const { showStoreMachineRecipeReview } = await import('@/components/store/StoreSoftwareReview');
                    if (lifetime.isCurrent()) showStoreMachineRecipeReview({
                        name: title, item: row.item, scope: lifetime.scope, machineId: recipeMachineId,
                    });
                }
        }
    }, [canUseAccountFacts, connections, lifetime, router, host, pluginId, project, onRevealSetting, machineId, serverId]);
    return { ...setup, open, skip: dismissalKey === null ? null : skip,
        recipeScope: canUseAccountFacts ? lifetime.scope : null } as const;
}
