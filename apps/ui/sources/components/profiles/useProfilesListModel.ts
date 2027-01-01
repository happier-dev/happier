import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';
import { readApprovalInvolvementChoiceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useAuthoringMemoryField } from '@/sync/domains/state/storage';
import * as React from 'react';
import { useProviderSettingsForServer } from '@/providers/hooks/useProviderSettings';
import { useAcpCatalogForServer } from '@/sync/store/useAcpCatalog';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { resolveRoleEngineTargetKey } from '@/components/roles/catalog/useRoleEnginePresentation';
import { useCrewCollection, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { readProfileEnabledById, type ProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import { resolveVisibleBuiltInLaunchProfiles } from '@/sync/domains/profiles/visibleBuiltInLaunchProfiles';
import { useCurrentSecretBindingsByProfileIdMutable, useSetting } from '@/sync/domains/state/storage';
import { approvalInvolvementTitle } from '@/components/settings/levels/approvalInvolvementWords';
import { t } from '@/text';

import { resolveProfileBackendTargetKeyForEntry } from './edit/profileBackendEntryStorage';
import { buildProfilesListGroups, getDefaultProfileListStrings, getProfileFacts, getProfileStartTargetTitle, getProfileSubtitle } from './profileListModel';

export type PresentedProfile = AIBackendProfile & Pick<LaunchProfileV2, 'preferredAgentTargetKey' | 'startsAs' | 'settings' | 'toolCalls'>;

/** What tells a Preset apart after who does the work: "no folder · new worktree · tool calls hidden" (lab presetEditor:a). */
function presetPlaceFacts(profile: PresentedProfile): string | undefined {
    const { placement } = profile;
    const level = readApprovalInvolvementChoiceV1(profile.settings);
    return joinHappierFacts(
        placement && typeof placement === 'object' && 'kind' in placement && placement.kind === 'managed' ? t('profilesPage.factNoFolder') : null,
        profile.checkout === 'create_worktree' ? t('profilesPage.usedByNewWorktree') : null,
        profile.toolCalls === 'hidden' ? t('profilesPage.factToolCallsHidden') : null,
        level ? approvalInvolvementTitle(level) : null) || undefined;
}

/**
 * The profiles a list shows, grouped (favorites, your profiles, built-in), with what each row says
 * about the agents it runs on. One owner for every profile list: pickers, the Settings › Profiles
 * page and its collection rail.
 */
export function useProfilesListModel(params: Readonly<{
    customProfiles: PresentedProfile[];
    favoriteProfileIds: string[];
    profileEnabledById?: ProfileEnabledById | null;
    includeDisabledProfiles?: boolean;
    machineId: string | null;
    serverId?: string | null;
    addressed?: ServerAccountScopeLifetime;
}>) {
    const { snapshot: acpCatalog } = useAcpCatalogForServer(params.serverId, params.addressed?.scope);
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const settingsProfileEnabledByIdRaw = useSetting('profileEnabledById');
    const settingsProfileEnabledById = React.useMemo(
        () => readProfileEnabledById(settingsProfileEnabledByIdRaw),
        [settingsProfileEnabledByIdRaw],
    );
    const lastUsedProfile = useAuthoringMemoryField('lastUsedProfile');
    const [secretBindingsByProfileId] = useCurrentSecretBindingsByProfileIdMutable();
    const providerMigration = useProviderSettingsForServer(params.serverId).migration;
    const profileEnabledById = params.profileEnabledById ?? settingsProfileEnabledById;

    const enabledAgentIds = React.useMemo(() => {
        return getEnabledAgentIds({ backendEnabledByTargetKey });
    }, [backendEnabledByTargetKey]);
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        sections: DAEMON_AGENT_CATALOG_SECTIONS,
        machineId: params.machineId,
        serverId: params.serverId,
        enabled: Boolean(params.machineId),
    });
    const resolvedBackendEntries = React.useMemo(() => {
        return getResolvedBackendCatalogEntries({
            enabledAgentIds,
            acpCatalogSnapshot: acpCatalog?.catalog,
            backendEnabledByTargetKey,
            discoveredBackendIds: daemonMergedProjection.inputs?.discoveredBackendIds ?? undefined,
            mergedProviderProjectionById: daemonMergedProjection.inputs?.mergedProviderProjectionById ?? null,
            mergedBackendProjectionById: daemonMergedProjection.inputs?.mergedBackendProjectionById ?? null,
        });
    }, [
        acpCatalog,
        backendEnabledByTargetKey,
        daemonMergedProjection.inputs?.discoveredBackendIds,
        daemonMergedProjection.inputs?.mergedBackendProjectionById,
        daemonMergedProjection.inputs?.mergedProviderProjectionById,
        enabledAgentIds,
    ]);
    const builtInProfiles = React.useMemo(() => resolveVisibleBuiltInLaunchProfiles({
        lastUsedProfile,
        favoriteProfileIds: params.favoriteProfileIds,
        profileEnabledById: profileEnabledById ?? {},
        secretBindingsByProfileId: secretBindingsByProfileId ?? {},
        migration: providerMigration,
    }), [lastUsedProfile, params.favoriteProfileIds, profileEnabledById, providerMigration, secretBindingsByProfileId]);
    const needsRoles = [...params.customProfiles, ...builtInProfiles].some((profile: PresentedProfile) => !profile.preferredAgentTargetKey && profile.startsAs?.kind === 'role');
    const { entries: roles } = useRoleCatalog(params.serverId, params.addressed, needsRoles);
    const rolesById = React.useMemo(() => new Map(roles.map(entry => [entry.roleId, entry.role])), [roles]);
    const allProfiles = React.useMemo<PresentedProfile[]>(() => [...params.customProfiles, ...builtInProfiles], [builtInProfiles, params.customProfiles]);
    const needsCrews = allProfiles.some(profile => profile.startsAs?.kind === 'crew');
    const crewActions = useScopedCrewActions(params.addressed ?? params.serverId, needsCrews);
    const crewCatalog = useCrewCollection(crewActions.api, needsCrews && crewActions.ready);
    const crewNamesById = React.useMemo(() => new Map(crewCatalog.items.map(crew => [crew.crewId, crew.name])), [crewCatalog.items]);
    const machineIds = React.useMemo(() => allProfiles.flatMap(profile => {
        const placement = profile.placement;
        return placement && typeof placement === 'object' && 'fixed' in placement ? [placement.fixed.machineId] : [];
    }), [allProfiles]);
    const machineNamesById = useMachineDisplayNamesById(machineIds, { serverId: params.serverId ?? undefined });
    const strings = React.useMemo(() => getDefaultProfileListStrings(enabledAgentIds), [enabledAgentIds]);

    const groups = React.useMemo(() => buildProfilesListGroups({
        customProfiles: params.customProfiles,
        builtInProfiles,
        favoriteProfileIds: params.favoriteProfileIds,
        backendEntries: params.includeDisabledProfiles ? undefined : resolvedBackendEntries,
        profileEnabledById,
        includeDisabledProfiles: params.includeDisabledProfiles,
    }), [builtInProfiles, resolvedBackendEntries, profileEnabledById, params.customProfiles, params.favoriteProfileIds, params.includeDisabledProfiles]);

    const describe = React.useCallback((profile: PresentedProfile, preferredAgentTargetKey?: string | null) => {
        // A Session Preset names the Agent it starts, including an Agent fixed by its Role.
        const preferred = preferredAgentTargetKey ?? profile.preferredAgentTargetKey;
        const role = !preferred && profile.startsAs?.kind === 'role' ? rolesById.get(profile.startsAs.roleId) : undefined;
        const roleEngine = role?.engine;
        const targetKey = preferred ?? (roleEngine ? resolveRoleEngineTargetKey(roleEngine.agentTargetKey) : undefined);
        const title = targetKey ? resolvedBackendEntries.find(entry => entry.backendTargetKey === targetKey
            || resolveProfileBackendTargetKeyForEntry(entry) === targetKey)?.title : undefined;
        const startTargetTitle = getProfileStartTargetTitle(profile, {
            crewNamesById,
            crewCatalogPending: crewCatalog.pending,
            machineNamesById,
            unavailableLabel: t('common.unavailable'),
            loadingLabel: t('common.loading'),
        });
        return { profile, enabledAgentIds, backendEntries: resolvedBackendEntries, strings,
            // A Role without its own Agent is named itself: what it starts as is what tells this Preset apart.
            // A fixed Machine stands after who does the work; a Crew is that itself.
            preferredAgentTitle: joinHappierFacts(profile.startsAs?.kind === 'crew' ? null
                : title || (role ? roleDisplayName(role) : !preferred && profile.startsAs ? t('crews.roleDefault') : null), startTargetTitle) || null };
    }, [crewCatalog.pending, crewNamesById, enabledAgentIds, machineNamesById, resolvedBackendEntries, rolesById, strings]);
    const describeProfile = React.useCallback((profile: PresentedProfile) => profile.id === DEFAULT_SESSION_PRESET_ID
        ? t('profilesPage.builtInCodeDescription')
        : getProfileSubtitle({ ...describe(profile), alsoSets: presetPlaceFacts(profile) }), [describe]);
    const describeProfileFacts = React.useCallback((profile: AIBackendProfile, preferredAgentTargetKey?: string | null) =>
        getProfileFacts(describe(profile, preferredAgentTargetKey)), [describe]);

    return { groups, enabledAgentIds, resolvedBackendEntries, strings, profileEnabledById, lastUsedProfile, describeProfile, describeProfileFacts };
}
