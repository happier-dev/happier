import { listAccountSettingsSavedSecretReferences, type AccountSettingsSavedSecretReference,
    type SavedSecretReferenceCatalogsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';
import { projectConnectedAccountCredentialReferenceSources } from '@/sync/domains/connectedServices/connectedAccountCredentialReferenceSources';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getProfileCatalogSnapshot, subscribeProfileCatalogSnapshots } from './profileCatalogSnapshot';
import { getProviderCatalogSnapshot, subscribeProviderCatalogSnapshots } from './providerCatalogSnapshot';
import { getMcpServerCatalogSnapshot, subscribeMcpServerCatalogSnapshots } from './mcpServerCatalogSnapshot';
import { getAcpCatalogSnapshot, subscribeAcpCatalogSnapshots } from './acpCatalogSnapshot';
import { getConnectedAccountCatalogValue, subscribeConnectedAccountCatalogSnapshots } from './connectedAccountCatalogSnapshot';
import { getNotificationChannelCatalogValue, subscribeNotificationChannelCatalogSnapshots } from './notificationChannelCatalogSnapshot';
import { getPromptLibraryCatalogValue, subscribePromptLibraryCatalogSnapshots } from './promptLibraryCatalogSnapshot';
import { getRemoteHostCatalogSnapshot, subscribeRemoteHostCatalogSnapshots } from './remoteHostCatalogSnapshot';
import { getConnectedMetadataCatalog, subscribeConnectedMetadataCatalog } from './connectedMetadataCatalogSnapshot';
import { observeProfileCatalog } from '@/sync/engine/settings/profileCatalogEngine';
import { observeProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { observeMcpServerCatalog } from '@/sync/engine/settings/mcpServerCatalogEngine';
import { observeAcpCatalog } from '@/sync/engine/settings/acpCatalogEngine';
import { observeConnectedAccountCatalog } from '@/sync/engine/settings/connectedAccountCatalogEngine';
import { observeNotificationChannelCatalog } from '@/sync/engine/settings/notificationChannelCatalogEngine';
import { observePromptLibraryCatalog } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { observeRemoteHostCatalog } from '@/sync/engine/settings/remoteHostCatalogEngine';
import { observeConnectedMetadataCatalog } from '@/sync/engine/settings/connectedMetadataCatalogEngine';
import { observeSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { readSavedSecretCatalogEntry, subscribeSavedSecretCatalogSnapshots } from './savedSecretCatalogSnapshot';
import { projectSavedSecretUsedByV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { projectManagedMachinePresetSavedSecretReferenceV1, readManagedMachinePresetSavedSecretUseV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readMachinePresetsSnapshot, subscribeMachinePresets } from '@/sync/engine/machines/machinePresetsResource';
import { isOpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

/**
 * While a surface shows the census, each catalog's own loader keeps its input present: a cold Account
 * otherwise never completes coverage, because nothing else has opened those catalogs yet.
 */
export function observeSavedSecretUsedBySources(scope: ServerAccountScope): () => void {
    const releases = [observeProfileCatalog(scope), observeProviderCatalog(scope), observeMcpServerCatalog(scope), observeAcpCatalog(scope),
        observeConnectedAccountCatalog(scope, 'configurations'), observeConnectedAccountCatalog(scope, 'purposes'),
        observeNotificationChannelCatalog(scope), observePromptLibraryCatalog(scope), observeRemoteHostCatalog(scope), observeConnectedMetadataCatalog(scope),
        observeSavedSecretCatalog(scope, { includeMaterial: false, includeReferenceCensus: true })];
    return () => { for (const release of releases) release(); };
}

/** Presets belong to a Home's identity, so a Home that has none has no presets either. */
const NO_PRESETS: ReturnType<typeof readMachinePresetsSnapshot> = { value: [], loading: false, error: null };

/** Retained census inputs only. This read never observes/loads a catalog. */
export function readSavedSecretUsedBySources(scope: ServerAccountScope | null, ref?: string | null) {
    const state = getStorage().getState();
    const homeId = scope ? getServerProfileById(scope.serverId)?.serverIdentityId : undefined;
    return {
        settingsScope: state.settingsScope, settings: state.savedSecretReferenceSettings,
        profileAccountId: state.profile.id, connectedAccounts: state.profile.connectedAccountsV4,
        connectedAccountLabels: getConnectedMetadataCatalog(scope).labelsByKey,
        hideConnectedAccountIdentities: state.localSettings.hideConnectedAccountIdentities,
        profiles: getProfileCatalogSnapshot(scope), providers: getProviderCatalogSnapshot(scope),
        mcp: getMcpServerCatalogSnapshot(scope), acp: getAcpCatalogSnapshot(scope),
        configurations: getConnectedAccountCatalogValue(scope, 'configurations'),
        purposes: getConnectedAccountCatalogValue(scope, 'purposes'),
        notifications: getNotificationChannelCatalogValue(scope),
        registry: getPromptLibraryCatalogValue(scope, 'registry-sources'),
        remoteHosts: getRemoteHostCatalogSnapshot(scope),
        machinePresets: scope && homeId ? readMachinePresetsSnapshot(scope.serverId, homeId, scope.accountId) : NO_PRESETS,
        deploymentReferenceState: ref ? readSavedSecretCatalogEntry(scope, ref)?.deploymentReferenceState : undefined,
    };
}

export type SavedSecretUsedByProjection =
    | Readonly<{ status: 'loading' | 'unavailable'; references: null }>
    | Readonly<{ status: 'ready'; references: readonly AccountSettingsSavedSecretReference[] }>;

/** Metadata coverage belongs to each retained catalog; missing coverage never proves unused. */
export function projectSavedSecretUsedBy(scope: ServerAccountScope | null, ref: string | null,
    source: ReturnType<typeof readSavedSecretUsedBySources>,
): SavedSecretUsedByProjection {
    if (!scope || !ref || !areServerAccountScopesEqual(scope, source.settingsScope)
        || source.profileAccountId !== scope.accountId) return { status: 'unavailable', references: null };
    const { profiles, providers, mcp, acp, configurations, purposes, notifications, registry, remoteHosts, machinePresets } = source;
    if (!profiles?.dataComplete || profiles.catalog.status !== 'ready'
        || providers?.catalog.status !== 'ready' || mcp.status !== 'ready' || acp?.catalog.status !== 'ready'
        || configurations.status !== 'ready' || purposes.status !== 'ready' || notifications.status !== 'ready'
        || registry.status !== 'ready' || remoteHosts?.catalog.status !== 'ready'
        || !machinePresets.value || machinePresets.error) return { status: 'loading', references: null };
    const catalogs: SavedSecretReferenceCatalogsV1 = {
        profileRecords: profiles.catalog.records.map(row => row.record),
        profileControl: profiles.catalog.control?.record ?? null, artifactsById: profiles.artifactsById,
        providerConnections: providers.data, mcp: mcp.value, acp: acp.data,
        connectedConfigurations: configurations.value, connectedPurposes: purposes.value,
        notificationChannels: { v: 1, channels: [...notifications.channels] },
        registrySources: registry.value, remoteHostRecords: remoteHosts.data,
        connectedAccountCredentials: projectConnectedAccountCredentialReferenceSources(source.connectedAccounts, source.connectedAccountLabels,
            ({ label, labelKind, email, accountId }) => presentConnectedAccountIdentity({
                hidden: source.hideConnectedAccountIdentities === true,
                label: label ?? null, labelKind, email: email ?? null, accountId: accountId ?? null,
            })),
    };
    try {
        const opened = machinePresets.value.filter(isOpenedManagedMachinePresetV1);
        const known = [...listAccountSettingsSavedSecretReferences(source.settings, ref, catalogs), ...opened.flatMap(preset => {
            const use = readManagedMachinePresetSavedSecretUseV1(preset, ref);
            return use ? [projectManagedMachinePresetSavedSecretReferenceV1(use)] : [];
        })];
        // A preset this Account can't open never proves the secret unused.
        if (known.length === 0 && opened.length < machinePresets.value.length) return { status: 'unavailable', references: null };
        const references = projectSavedSecretUsedByV1({ ref, deploymentReferenceState: source.deploymentReferenceState, references: known });
        return references === null ? { status: 'unavailable', references: null } : { status: 'ready', references };
    } catch { return { status: 'unavailable', references: null }; } // Invalid carriers settle unknown, rather than retaining an unused claim.
}

export function readSavedSecretUsedBy(scope: ServerAccountScope, ref: string): readonly AccountSettingsSavedSecretReference[] | null {
    return projectSavedSecretUsedBy(scope, ref, readSavedSecretUsedBySources(scope, ref)).references;
}

export function subscribeSavedSecretUsedBySources(listener: () => void, scope?: ServerAccountScope | null, ref?: string | null): () => void {
    const subscriptions = [getStorage().subscribe(listener, { savedSecretReferenceSettings: true, settingsScope: true, profile: ['id', 'connectedAccountsV4'], localSettings: ['hideConnectedAccountIdentities'] }), subscribeProfileCatalogSnapshots(listener),
        subscribeProviderCatalogSnapshots(listener), subscribeMcpServerCatalogSnapshots(listener), subscribeAcpCatalogSnapshots(listener),
        subscribeConnectedAccountCatalogSnapshots(listener), subscribeNotificationChannelCatalogSnapshots(listener),
        subscribePromptLibraryCatalogSnapshots(listener), subscribeRemoteHostCatalogSnapshots(listener), subscribeConnectedMetadataCatalog(listener),
        subscribeMachinePresets(scope ? [scope.serverId] : [], listener),
        subscribeSavedSecretCatalogSnapshots(listener, scope && ref ? { scope, refs: [ref] } : undefined)];
    return () => { for (const unsubscribe of subscriptions) unsubscribe(); };
}
