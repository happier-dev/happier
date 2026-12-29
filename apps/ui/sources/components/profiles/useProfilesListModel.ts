import { useAuthoringMemoryField } from '@/sync/domains/state/storage';
import * as React from 'react';
import { useProviderSettingsForServer } from '@/providers/hooks/useProviderSettings';
import { useAcpCatalogForServer } from '@/sync/store/useAcpCatalog';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { readProfileEnabledById, type ProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import { resolveVisibleBuiltInLaunchProfiles } from '@/sync/domains/profiles/visibleBuiltInLaunchProfiles';
import { useCurrentSecretBindingsByProfileIdMutable, useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { resolveProfileBackendTargetKeyForEntry } from './edit/profileBackendEntryStorage';
import { buildProfilesListGroups, getDefaultProfileListStrings, getProfileFacts, getProfileSubtitle } from './profileListModel';

/**
 * The profiles a list shows, grouped (favorites, your profiles, built-in), with what each row says
 * about the agents it runs on. One owner for every profile list: pickers, the Settings › Profiles
 * page and its collection rail.
 */
export function useProfilesListModel(params: Readonly<{
    customProfiles: AIBackendProfile[];
    favoriteProfileIds: string[];
    profileEnabledById?: ProfileEnabledById | null;
    includeDisabledProfiles?: boolean;
    machineId: string | null;
    serverId?: string | null;
}>) {
    const { snapshot: acpCatalog } = useAcpCatalogForServer(params.serverId);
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
    const strings = React.useMemo(() => getDefaultProfileListStrings(enabledAgentIds), [enabledAgentIds]);

    const groups = React.useMemo(() => {
        const builtInProfiles = resolveVisibleBuiltInLaunchProfiles({
            lastUsedProfile,
            favoriteProfileIds: params.favoriteProfileIds,
            profileEnabledById: profileEnabledById ?? {},
            secretBindingsByProfileId: secretBindingsByProfileId ?? {},
            migration: providerMigration,
        });
        return buildProfilesListGroups({
            customProfiles: params.customProfiles,
            builtInProfiles,
            favoriteProfileIds: params.favoriteProfileIds,
            backendEntries: params.includeDisabledProfiles ? undefined : resolvedBackendEntries,
            profileEnabledById,
            includeDisabledProfiles: params.includeDisabledProfiles,
        });
    }, [resolvedBackendEntries, lastUsedProfile, profileEnabledById, params.customProfiles, params.favoriteProfileIds, params.includeDisabledProfiles, providerMigration, secretBindingsByProfileId]);

    const describe = React.useCallback((profile: AIBackendProfile, preferredAgentTargetKey?: string | null) => {
        // A Session preset names the Agent it starts, which says more than the Agents it could run on.
        const preferred = preferredAgentTargetKey ?? ('preferredAgentTargetKey' in profile ? profile.preferredAgentTargetKey : null);
        return { profile, enabledAgentIds, backendEntries: resolvedBackendEntries, strings,
            preferredAgentTitle: preferred
                ? resolvedBackendEntries.find((entry) => resolveProfileBackendTargetKeyForEntry(entry) === preferred
                    || entry.backendTargetKey === preferred)?.title ?? null
                // One that starts as a Role or Crew and names no Agent uses theirs, as its own page says.
                : 'startsAs' in profile && profile.startsAs ? t('crews.roleDefault') : null };
    }, [enabledAgentIds, resolvedBackendEntries, strings]);
    const describeProfile = React.useCallback((profile: AIBackendProfile) => getProfileSubtitle(describe(profile)), [describe]);
    const describeProfileFacts = React.useCallback((profile: AIBackendProfile, preferredAgentTargetKey?: string | null) =>
        getProfileFacts(describe(profile, preferredAgentTargetKey)), [describe]);

    return { groups, enabledAgentIds, resolvedBackendEntries, strings, profileEnabledById, lastUsedProfile, describeProfile, describeProfileFacts };
}
