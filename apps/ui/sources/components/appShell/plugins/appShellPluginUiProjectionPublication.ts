import { APP_SHELL_PRESENTATION_FIELDS_BY_SECTION, type AppShellPresentationSection } from '@/sync/domains/plugins/ui/projectionSections';
import { DAEMON_PROJECTION_SESSION_INBOX_RESOURCES } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { getPluginMachineExecutionOriginRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginMachineMaterializationV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { shallow } from 'zustand/shallow';

import type { PluginAccountUiProjectionInputs } from '@/sync/domains/plugins/availability/reader';
import { createPluginUiProjectedActionResolver, EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { readPluginUiContributionOrigin, retainPluginUiProjectionValue } from '@/sync/domains/plugins/ui/projectionOrigins';
import { selectPresentedPluginUiProjection } from '@/sync/domains/plugins/ui/presentedPluginUiProjection';
import { selectPluginDestinationSurfacePlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import {
    createInstalledPluginUiProjectionDeclarationBatch,
    createInstalledPluginUiProjectionPublication,
    createPluginUiExecutionOriginCandidatePublication,
    createPluginUiProjectionUnionPublication,
    projectMachinePluginUiAction,
    type PluginUiExecutionOriginCandidateFacts,
    type PluginUiProjectionUnion,
    type PluginUiProjectionUnionMember,
    type PluginUiProjectionUnionOriginSelections,
} from '@/sync/domains/plugins/ui/projectionUnion';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { PluginUiClientExecutableProjectionSource } from '@/components/plugins/reactNative/clientExecutableProjection';
import { readPluginUiAccountExecutableOrigin } from '@/components/plugins/reactNative/executableModuleHost';
import type { AppShellMachineActionAddress } from './committedPluginUiProjection';
import { settleAppShellProjectionAvailability } from './projectionAvailability';
import { createPluginSkillSourceIdentityPublication, EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY,
    type PluginSkillSourceIdentity } from '@/sync/domains/skills/pluginSkillSourceIdentity';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { loadPluginUiProjectionWarmCacheEntries, preparePluginUiProjectionWarmCacheEntries } from '@/sync/domains/state/warmCachePersistence';
import {
    createConnectedAccountDescriptorProjectionPublication,
    type ConnectedAccountDescriptorMachineProjection,
    type ConnectedAccountDescriptorProjectionResolution,
} from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { compareCodeUnits } from '@/utils/strings/compareCodeUnits';

export type AppShellPluginProjectionTarget = Readonly<{ machineId: string; serverId: string | null }>;
export type AppShellAccountScopedPluginExecutionOriginReport = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    origin: PluginMachineExecutionOriginV1 | null;
    selectableOrigins?: readonly PluginMachineExecutionOriginV1[];
    hasStoredTarget?: boolean;
    loading?: boolean;
}>;
type InstalledMachineDeclarations = Readonly<{
    models: readonly PluginUiProjectionModel[];
    completeUiPluginIds: ReadonlySet<string>;
    materializationsByPluginId: Readonly<Record<string, PluginMachineMaterializationV1>>;
    serverIdentityId: string;
    hasUnprovenDeclarations: boolean;
}>;

export function resolveAppShellPluginProjectionTargets(params: Readonly<{
    activeServerId: string | null;
    onlineMachineIds: readonly string[];
    materializationMachineIds?: readonly string[];
    retainedMachineIds?: readonly string[];
}>): readonly AppShellPluginProjectionTarget[] {
    const serverId = params.activeServerId?.trim() ? params.activeServerId : null;
    const machineIds = new Set(params.onlineMachineIds.filter(machineId => machineId.trim().length > 0));
    for (const id of [...params.materializationMachineIds ?? [], ...params.retainedMachineIds ?? []]) {
        const machineId = id.trim();
        if (machineId) machineIds.add(machineId);
    }
    return Object.freeze([...machineIds].map(machineId => Object.freeze({ machineId, serverId }))
        .sort((left, right) => compareCodeUnits(left.machineId, right.machineId)));
}

function isCurrent(lifetime: ActiveServerAccountScopeLifetime | null): boolean {
    return lifetime?.isCurrent() ?? true;
}

export type AppShellPluginUiProjectionSources = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    availabilityInputs: PluginAccountUiProjectionInputs | null;
    hostBundledUiEnabled: boolean;
    activeServerId: string | null;
    serverProfilesGeneration: number;
    activeInventoryLoaded: boolean;
    onlineMachineIds: readonly string[];
    selectableMachineIds: readonly string[];
}>;
export type AppShellPluginUiProjectionSnapshot = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    activeServerId: string | null;
    accountUiProjection: PluginUiProjectionModel | null;
    accountCensusPending: boolean;
    executionOriginMaterializations: readonly PluginMachineMaterializationV1[];
    executionOriginPluginIds: readonly string[];
    projectionTargets: readonly AppShellPluginProjectionTarget[];
    currentnessForActiveAccountByMachineId: ReadonlyMap<string, PluginUiProjectionCurrentness>;
    projectionUnion: PluginUiProjectionUnion;
    pluginUiProjection: PluginUiProjectionModel | null;
    mountedActionProjections: readonly PluginUiClientExecutableProjectionSource[];
    skillSourceIdentity: PluginSkillSourceIdentity;
    destinationSurfacePlacements: ReturnType<typeof selectPluginDestinationSurfacePlacements>;
    settingsPages: readonly PluginUiProjectionModel['settingsPagesById'][string][];
    candidateFactsByPluginId: ReadonlyMap<string, PluginUiExecutionOriginCandidateFacts>;
    executionOriginReportsByPluginId: ReadonlyMap<string, AppShellAccountScopedPluginExecutionOriginReport>;
    /**
     * Whether a registry source may still arrive: nothing published yet, the Account census pending, or a Machine
     * still establishing whose registry sources are unread. A Machine that answered them, or whose read failed, no
     * longer may, even while its other sections establish.
     */
    registrySourcesPending: boolean;
    /** The Machines still owing their registry sources: a surface that waits on them reads them. */
    registrySourcesPendingTargets: readonly AppShellPluginProjectionTarget[];
    connectedAccountResolution: ConnectedAccountDescriptorProjectionResolution;
}>;

const NO_MATERIALIZATIONS: readonly PluginMachineMaterializationV1[] = Object.freeze([]);
const NO_MODELS: readonly PluginUiProjectionModel[] = Object.freeze([]);
const EMPTY_MOUNTED_CLIENT_ACTION_PROJECTIONS: readonly PluginUiClientExecutableProjectionSource[] = Object.freeze([]);
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_TARGETS: readonly AppShellPluginProjectionTarget[] = Object.freeze([]);
const NO_MEMBERS: readonly PluginUiProjectionUnionMember[] = Object.freeze([]);
const NO_CURRENTNESS: ReadonlyMap<string, PluginUiProjectionCurrentness> = new Map();
const NO_FACTS: ReadonlyMap<string, PluginUiExecutionOriginCandidateFacts> = new Map();
const NO_DESTINATION_PLACEMENTS: ReturnType<typeof selectPluginDestinationSurfacePlacements> = Object.freeze([]);
const NO_SETTINGS_PAGES: readonly PluginUiProjectionModel['settingsPagesById'][string][] = Object.freeze([]);
// Nothing published for this Account and Home yet is pending, not unavailable: a reader keeps waiting instead of
// certifying an empty catalog. Unavailable comes only from published sources (no Machine, a failed census).
/**
 * Data families publish when their own read settles, alongside any retained Machine presentation.
 * Unread families keep their retained value.
 */
const partialPresentationByRead = new WeakMap<PluginUiProjectionModel, Readonly<{
    retained: PluginUiProjectionModel; registrySources: boolean; skills: boolean; themes: boolean;
    listExtensions: boolean; sections: readonly AppShellPresentationSection[] | undefined; model: PluginUiProjectionModel;
}>>();
function withReadPresentationFamilies(retained: PluginUiProjectionModel | null, read: PluginUiProjectionModel,
    registrySources: boolean, skills: boolean, themes: boolean, listExtensions: boolean,
    sections?: readonly AppShellPresentationSection[]): PluginUiProjectionModel {
    if (!sections && registrySources && (!retained || retained.generation == null)) return read;
    const base = retained ?? EMPTY_PLUGIN_UI_PROJECTION;
    const held = partialPresentationByRead.get(read);
    if (held?.retained === base && held.registrySources === registrySources && held.skills === skills && held.themes === themes
        && held.listExtensions === listExtensions && held.sections === sections) return held.model;
    const installedPackagesById = sections ? { ...base.installedPackagesById, ...read.installedPackagesById }
        : { ...read.installedPackagesById, ...base.installedPackagesById };
    if (themes) for (const theme of Object.values(read.themesById)) {
        const installed = read.installedPackagesById[theme.pluginId];
        if (installed) installedPackagesById[theme.pluginId] = installed;
    }
    const model: PluginUiProjectionModel = Object.freeze({ ...base,
        generation: base.generation ?? read.generation,
        diagnostics: sections ? read.diagnostics : base.diagnostics,
        installedPackagesById: Object.freeze(installedPackagesById),
        registrySourcesById: registrySources ? read.registrySourcesById : base.registrySourcesById,
        skillsById: skills ? read.skillsById : base.skillsById,
        themesById: themes ? read.themesById : base.themesById,
        listExtensionsById: listExtensions ? read.listExtensionsById : base.listExtensionsById,
        ...Object.fromEntries((sections ?? []).flatMap(section => APP_SHELL_PRESENTATION_FIELDS_BY_SECTION[section]
            .map(field => [
                field,
                section === DAEMON_PROJECTION_SESSION_INBOX_RESOURCES && field === 'resourcesById' && !(sections ?? []).includes('resourcesById')
                    ? Object.freeze({
                        ...Object.fromEntries(Object.entries(base.resourcesById).filter(([, entry]) => entry.sessionInbox === undefined)),
                        ...read.resourcesById,
                    })
                    : read[field],
            ] as const))) });
    partialPresentationByRead.set(read, { retained: base, registrySources, skills, themes, listExtensions, sections, model });
    return model;
}

function withdrawUninstalledThemes(projection: PluginUiProjectionModel | null,
    installations: InstalledMachineDeclarations['materializationsByPluginId'] | undefined): PluginUiProjectionModel | null {
    if (!projection) return projection;
    const themes = Object.entries(projection.themesById);
    const installed = themes.filter(([, theme]) => installations && Object.hasOwn(installations, theme.pluginId));
    return installed.length === themes.length ? projection
        : Object.freeze({ ...projection, themesById: Object.freeze(Object.fromEntries(installed)) });
}

const EMPTY_UNION: PluginUiProjectionUnion = Object.freeze({ pluginUiProjection: null, phase: 'establishing',
    interactionEnabled: false, hasEstablishingMembers: false, machineId: null, serverId: null });
export const EMPTY_APP_SHELL_PLUGIN_UI_PROJECTION_SNAPSHOT: AppShellPluginUiProjectionSnapshot = Object.freeze({ accountLifetime: null,
    activeServerId: null,
    accountUiProjection: null, accountCensusPending: false, executionOriginMaterializations: NO_MATERIALIZATIONS,
    executionOriginPluginIds: NO_IDS, projectionTargets: NO_TARGETS,
    currentnessForActiveAccountByMachineId: NO_CURRENTNESS,
    projectionUnion: EMPTY_UNION, pluginUiProjection: null, mountedActionProjections: EMPTY_MOUNTED_CLIENT_ACTION_PROJECTIONS,
    skillSourceIdentity: EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY, candidateFactsByPluginId: NO_FACTS,
    executionOriginReportsByPluginId: new Map(),
    destinationSurfacePlacements: NO_DESTINATION_PLACEMENTS, settingsPages: NO_SETTINGS_PAGES,
    connectedAccountResolution: Object.freeze({ kind: 'loading', descriptors: Object.freeze([]), conflicts: Object.freeze([]) }),
    registrySourcesPending: true, registrySourcesPendingTargets: NO_TARGETS });
const EMPTY_SNAPSHOT = EMPTY_APP_SHELL_PLUGIN_UI_PROJECTION_SNAPSHOT;

type InstalledPlugins = PluginAccountUiProjectionInputs['installedPlugins'];
type InstalledPlugin = NonNullable<InstalledPlugins>[number];
type Installation = InstalledPlugin['installations'][number];

function installationsByMachine(plugin: InstalledPlugin | undefined): Map<string, Installation[]> {
    const byMachine = new Map<string, Installation[]>();
    for (const installation of plugin?.installations ?? []) {
        const { machineId } = installation.materialization;
        const rows = byMachine.get(machineId);
        if (rows) rows.push(installation);
        else byMachine.set(machineId, [installation]);
    }
    return byMachine;
}


export type AppShellPluginUiProjectionPublication = Readonly<{
    publishSources(sources: AppShellPluginUiProjectionSources): void;
    publishMountedActions(owner: symbol, lifetime: ActiveServerAccountScopeLifetime | null,
        source: PluginUiClientExecutableProjectionSource | null): void;
    publishMachineCurrentness(machineId: string, lifetime: ActiveServerAccountScopeLifetime | null, currentness: PluginUiProjectionCurrentness): void;
    publishExecutionOrigin(pluginId: string, lifetime: ActiveServerAccountScopeLifetime | null, origin: PluginMachineExecutionOriginV1 | null,
        selectableOrigins: readonly PluginMachineExecutionOriginV1[], hasStoredTarget?: boolean, loading?: boolean): void;
    withdrawExecutionOriginReport(pluginId: string, lifetime: ActiveServerAccountScopeLifetime | null, serverId: string | null): void;
    acquireExecutionOriginDemand(pluginId: string): () => void;
    prepareExecutionOriginSelection(pluginId: string, lifetime: ActiveServerAccountScopeLifetime): Promise<Readonly<{
        snapshot: AppShellPluginUiProjectionSnapshot;
        release: () => void;
    }> | null>;
    readExecutionOriginCandidates(pluginId: string): PluginUiExecutionOriginCandidateFacts | null;
    readMachineActionProjection(address: AppShellMachineActionAddress): PluginUiProjectionModel | null;
    isAccountUiProjectionPending(projection: PluginUiProjectionModel): boolean;
    getSnapshot(): AppShellPluginUiProjectionSnapshot;
    /** The published Home, read without deriving pending origin reports. */
    readActiveServerId(): AppShellPluginUiProjectionSnapshot['activeServerId'];
    subscribe(listener: () => void, scope?: 'committed'): () => void;
    dispose(): void;
}>;

function retainPluginIds(previous: readonly string[], declared: readonly string[], reported: ReadonlyMap<string, number>): readonly string[] {
    const ids = [...new Set([...declared, ...reported.keys()])].sort(compareCodeUnits);
    return previous.length === ids.length && previous.every((id, index) => id === ids[index]) ? previous : Object.freeze(ids);
}

/** The AppShell's existing aggregation owner, published by sources rather than evaluated by readers. */
export function createAppShellPluginUiProjectionPublication(): AppShellPluginUiProjectionPublication {
    let sources: AppShellPluginUiProjectionSources | null = null;
    let snapshot = EMPTY_SNAPSHOT;
    // Derivation inputs stay private: changing a supplier list is not itself
    // a consumer publication when the union and candidates are unchanged.
    let unionMembers = NO_MEMBERS;
    let membersByMachineId: ReadonlyMap<string, PluginUiProjectionUnionMember> = new Map();
    let originReports: ReadonlyMap<string, AppShellAccountScopedPluginExecutionOriginReport> = new Map();
    let groupedOriginReports = originReports;
    let selectableByMachine: ReadonlyMap<string, Readonly<{
        byPlugin: ReadonlyMap<string, readonly PluginMachineExecutionOriginV1[]>;
        origins: readonly PluginMachineExecutionOriginV1[];
    }>> = new Map();
    let selections: PluginUiProjectionUnionOriginSelections = new Map();
    let explicitSelections: PluginUiProjectionUnionOriginSelections = new Map();
    const originDemand = new Map<string, number>();
    let descriptorOriginDemand: ReadonlySet<string> = new Set();
    let installedInput: InstalledPlugins | undefined;
    const installationGroupsByMachine = new Map<string, Map<string, readonly Installation[]>>();
    let installedByMachineId: ReadonlyMap<string, InstalledMachineDeclarations> = new Map();
    let reportedMachines: PluginAccountUiProjectionInputs['reportedMachines'];
    let reportedHomeByMachineId: ReadonlyMap<string, string> = new Map();
    let targetBasis: readonly unknown[] = [];
    let sourcePluginIds = NO_IDS;
    const reportedPluginSupply = new Map<string, number>();
    let identityBasis: readonly unknown[] = [];
    let activeServerIdentity: string | undefined;
    let retirement: { dispose(): void } | undefined;
    let union = createPluginUiProjectionUnionPublication();
    let accountMerge = createInstalledPluginUiProjectionPublication();
    let candidates = createPluginUiExecutionOriginCandidatePublication();
    let connectedAccounts = createConnectedAccountDescriptorProjectionPublication();
    let skills = createPluginSkillSourceIdentityPublication();
    const machineMerges = new Map<string, ReturnType<typeof createInstalledPluginUiProjectionPublication>>();
    /**
     * Origin candidates for Machines whose presentation sections are unread. Administration ranks
     * every candidate from installed-package facts; the union's presentation members stay
     * establishing for them, so an unread section is never published as an empty catalog.
     */
    const candidateMembersByMachineId = new Map<string, Readonly<{ member: PluginUiProjectionUnionMember;
        packages: PluginUiProjectionModel; candidate: PluginUiProjectionUnionMember;
        merge: ReturnType<typeof createInstalledPluginUiProjectionPublication> }>>();
    let candidateMembers = NO_MEMBERS;
    const mountedActions = new Map<symbol, Readonly<{
        source: PluginUiClientExecutableProjectionSource;
        lifetime: ActiveServerAccountScopeLifetime;
        retirement: ReturnType<ActiveServerAccountScopeLifetime['onRetire']>;
    }>>();
    const listeners = new Map<() => void, 'committed' | undefined>();
    const originSelectionWaiters = new Set<() => void>();
    // React layout effects report a wave of Machine changes. Stage only the
    // changed subjects and publish the aggregate once, including any origins
    // reported in the same turn. An exact read can settle the wave early.
    const pendingMachineReports = new Map<string, PluginUiProjectionCurrentness>();
    let originReportsPending = false;
    let publicationScheduled = false;
    let unnotifiedPrevious: AppShellPluginUiProjectionSnapshot | null = null;
    const notify = (notifiedPrevious: AppShellPluginUiProjectionSnapshot) => {
        const previous = unnotifiedPrevious ?? notifiedPrevious;
        unnotifiedPrevious = null;
        // Committed readers consume declarations/candidates, not the raw
        // Machine reports which Browser and Voice still observe through React.
        const committedChanged = previous.accountLifetime !== snapshot.accountLifetime
            || previous.activeServerId !== snapshot.activeServerId
            || previous.pluginUiProjection !== snapshot.pluginUiProjection
            || previous.candidateFactsByPluginId !== snapshot.candidateFactsByPluginId
            || previous.executionOriginReportsByPluginId !== snapshot.executionOriginReportsByPluginId
            || previous.accountCensusPending !== snapshot.accountCensusPending
            || previous.projectionUnion.hasEstablishingMembers !== snapshot.projectionUnion.hasEstablishingMembers
            || previous.projectionUnion.phase !== snapshot.projectionUnion.phase
            || previous.projectionUnion.interactionEnabled !== snapshot.projectionUnion.interactionEnabled
            || (previous.accountUiProjection === null) !== (snapshot.accountUiProjection === null)
            || previous.registrySourcesPending !== snapshot.registrySourcesPending;
        for (const [listener, scope] of listeners) if (scope !== 'committed' || committedChanged) listener();
        for (const settle of originSelectionWaiters) settle();
    };

    function resetDerived() {
        pendingMachineReports.clear();
        originReportsPending = false;
        unnotifiedPrevious = null;
        for (const member of mountedActions.values()) member.retirement.dispose();
        mountedActions.clear();
        unionMembers = NO_MEMBERS;
        membersByMachineId = new Map();
        originReports = new Map();
        groupedOriginReports = originReports;
        selectableByMachine = new Map();
        selections = new Map();
        explicitSelections = new Map();
        descriptorOriginDemand = new Set();
        installedInput = undefined;
        installationGroupsByMachine.clear();
        installedByMachineId = new Map();
        reportedMachines = undefined;
        reportedHomeByMachineId = new Map();
        targetBasis = [];
        sourcePluginIds = NO_IDS;
        reportedPluginSupply.clear();
        identityBasis = [];
        activeServerIdentity = undefined;
        machineMerges.clear();
        candidateMembersByMachineId.clear();
        candidateMembers = NO_MEMBERS;
        union = createPluginUiProjectionUnionPublication();
        accountMerge = createInstalledPluginUiProjectionPublication();
        candidates = createPluginUiExecutionOriginCandidatePublication();
        connectedAccounts = createConnectedAccountDescriptorProjectionPublication();
        skills = createPluginSkillSourceIdentityPublication();
        snapshot = EMPTY_SNAPSHOT;
    }

    function publishMountedActionSources(deferNotification = false) {
        const previous = snapshot;
        snapshot = Object.freeze({ ...snapshot, mountedActionProjections: mountedActions.size === 0
            ? EMPTY_MOUNTED_CLIENT_ACTION_PROJECTIONS
            : Object.freeze([...mountedActions.values()].map(member => member.source)) });
        // Retirement can occur while another component captures Account custody.
        // Withdraw the demand now; only its React notification is deferred.
        if (deferNotification) queueMicrotask(() => notify(previous));
        else notify(previous);
    }

    function dropOriginReport(pluginId: string): boolean {
        if (!originReports.has(pluginId)) return false;
        const reports = new Map(originReports);
        reports.delete(pluginId);
        originReports = reports;
        if (selections.has(pluginId)) {
            const next = new Map(selections);
            next.delete(pluginId);
            selections = next;
        }
        if (explicitSelections.has(pluginId)) {
            const next = new Map(explicitSelections);
            next.delete(pluginId);
            explicitSelections = next;
        }
        return true;
    }

    function schedulePublication() {
        if (publicationScheduled) return;
        publicationScheduled = true;
        queueMicrotask(() => {
            publicationScheduled = false;
            const previous = snapshot;
            derivePendingReports(false);
            if (unnotifiedPrevious) notify(unnotifiedPrevious);
            // A report with no selected origin can settle first open without changing the catalog.
            else if (snapshot === previous) for (const settle of originSelectionWaiters) settle();
        });
    }

    function scheduleOriginDerivation() {
        originReportsPending = true;
        schedulePublication();
    }

    function publishConnectedAccounts(targets: readonly AppShellPluginProjectionTarget[], currentness: ReadonlyMap<string, PluginUiProjectionCurrentness>,
        admitted: ReadonlySet<string>, accountLifetime: ActiveServerAccountScopeLifetime | null, duringDerivation = false) {
        // Account discovery already supplies authoring metadata to the registry.
        // Its completed answer must participate even when passive Machine
        // observers have no descriptor answer. This grants no native execution;
        // the existing union still reports incomplete Machine coverage.
        const descriptorInputs: ConnectedAccountDescriptorMachineProjection[] = sources?.availabilityInputs
            ? [{ kind: 'ready', descriptors: [] }] : [];
        const selectable = new Set(sources?.selectableMachineIds ?? NO_IDS);
        const demanded = new Set<string>();
        for (const { machineId } of targets) {
            const current = currentness.get(machineId);
            const projection = current?.connectedAccountProjection;
            if (!selectable.has(machineId)) continue;
            // Currentness owns the attempt's verdict. Retained descriptor
            // errors are not a failure of an establishing authority, and a
            // withdrawn authority is not a still-pending descriptor read.
            // A successful descriptor read settles independently of the rest
            // of this Machine's UI projection. Failed retained answers still
            // wait for the establishing attempt's own verdict.
            if (!current || (current.phase === 'establishing' && projection?.kind !== 'ready')) {
                descriptorInputs.push({ kind: 'loading' });
            } else if (current.phase === 'unavailable' || current.phase === 'retainedOffline') {
                descriptorInputs.push(projection?.kind === 'error' ? projection : { kind: 'error', reason: 'transport' });
            } else if (!projection) {
                descriptorInputs.push({ kind: 'loading' });
            } else if (projection.kind !== 'ready') {
                descriptorInputs.push(projection);
            } else {
                const executionUnavailablePluginIds = projection.descriptors.flatMap(descriptor => {
                    if (!descriptor.pluginId || !admitted.has(descriptor.pluginId)) return [];
                    demanded.add(descriptor.pluginId);
                    const report = originReports.get(descriptor.pluginId);
                    if (!report || report.accountLifetime !== accountLifetime || !isCurrent(report.accountLifetime)) {
                        descriptorInputs.push({ kind: 'loading' });
                        return [descriptor.pluginId];
                    }
                    return (selectableByMachine.get(machineId)?.origins ?? []).some(origin => getPluginMachineExecutionOriginRef(origin).pluginId === descriptor.pluginId)
                        ? [] : [descriptor.pluginId];
                });
                descriptorInputs.push({ kind: 'ready', descriptors: projection.descriptors, executionUnavailablePluginIds });
            }
        }
        if (demanded.size !== descriptorOriginDemand.size || [...demanded].some(id => !descriptorOriginDemand.has(id))) {
            descriptorOriginDemand = demanded;
            if (!duringDerivation) scheduleOriginDerivation();
        }
        const resolution = connectedAccounts.publish(descriptorInputs);
        const unavailableReasonCode = sources?.availabilityInputs?.unavailableReasonCode;
        if (!unavailableReasonCode) return resolution;
        // Failed Account discovery cannot establish a complete registry, even
        // when an individual Machine answers during an incremental update.
        const failed: ConnectedAccountDescriptorProjectionResolution = { ...resolution, kind: 'error',
            reason: unavailableReasonCode === 'plugin_availability_invalid_response' ? 'malformed' : 'transport' };
        return shallow(snapshot.connectedAccountResolution, failed) ? snapshot.connectedAccountResolution : Object.freeze(failed);
    }

    function derivePendingReports(quiet: boolean) {
        if (!originReportsPending && pendingMachineReports.size === 0) return;
        const previous = snapshot;
        publishDerived(quiet);
        if (quiet && snapshot !== previous && unnotifiedPrevious === null) unnotifiedPrevious = previous;
    }

    function updateReportedPluginSupply(before?: PluginUiProjectionCurrentness, after?: PluginUiProjectionCurrentness): boolean {
        const beforeUi = before?.pluginUiProjection?.installedPackagesById;
        const afterUi = after?.pluginUiProjection?.installedPackagesById;
        const beforePackages = before?.installedPackagesProjection?.installedPackagesById;
        const afterPackages = after?.installedPackagesProjection?.installedPackagesById;
        if (beforeUi === afterUi && beforePackages === afterPackages) return false;
        const oldIds = new Set([...Object.keys(beforeUi ?? {}), ...Object.keys(beforePackages ?? {})]);
        const newIds = new Set([...Object.keys(afterUi ?? {}), ...Object.keys(afterPackages ?? {})]);
        let membershipChanged = false;
        for (const id of oldIds) {
            if (newIds.has(id)) continue;
            const count = reportedPluginSupply.get(id)!;
            if (count === 1) {
                reportedPluginSupply.delete(id);
                membershipChanged = true;
            } else reportedPluginSupply.set(id, count - 1);
        }
        for (const id of newIds) {
            if (oldIds.has(id)) continue;
            const count = reportedPluginSupply.get(id) ?? 0;
            reportedPluginSupply.set(id, count + 1);
            membershipChanged ||= count === 0;
        }
        return membershipChanged;
    }

    function publishDerived(quiet = false, sourcesChanged = false) {
        if (!sources || !isCurrent(sources.accountLifetime)) return;
        const { accountLifetime, availabilityInputs } = sources;
        const previous = snapshot;
        const beforeReports = previous.currentnessForActiveAccountByMachineId;
        const changedMembers = new Set<string>();
        let reports: Map<string, PluginUiProjectionCurrentness> | undefined;
        let descriptorsChanged = false;
        for (const [machineId, report] of pendingMachineReports) {
            const before = beforeReports.get(machineId);
            (reports ??= new Map(beforeReports)).set(machineId, report);
            descriptorsChanged ||= (before?.connectedAccountProjection ?? null) !== (report.connectedAccountProjection ?? null);
            if ((before?.pluginUiProjection ?? null) !== report.pluginUiProjection
                || (before?.phase ?? 'establishing') !== report.phase
                || before?.unavailableReasonCode !== report.unavailableReasonCode
                || (before?.interactionEnabled ?? false) !== report.interactionEnabled
                || (before?.installedPackagesProjection ?? null) !== (report.installedPackagesProjection ?? null)
                || (before?.presentedPluginIds ?? null) !== (report.presentedPluginIds ?? null)
                || (before?.mountedPresentationPluginIds ?? null) !== (report.mountedPresentationPluginIds ?? null)
                || before?.currentPresentationSections !== report.currentPresentationSections
                || (before?.registrySourcesCurrent ?? false) !== (report.registrySourcesCurrent ?? false)
                || (before?.skillsCurrent ?? false) !== (report.skillsCurrent ?? false)
                || (before?.themesCurrent ?? false) !== (report.themesCurrent ?? false)
                || (before?.listExtensionsCurrent ?? false) !== (report.listExtensionsCurrent ?? false)) changedMembers.add(machineId);
        }
        pendingMachineReports.clear();
        const machineReports = reports ?? beforeReports;
        if (!sourcesChanged && !originReportsPending && changedMembers.size === 0) {
            if (!reports) return;
            snapshot = Object.freeze({ ...previous, currentnessForActiveAccountByMachineId: reports,
                connectedAccountResolution: descriptorsChanged
                    ? publishConnectedAccounts(previous.projectionTargets, reports, new Set(previous.executionOriginPluginIds), accountLifetime)
                    : previous.connectedAccountResolution });
            if (!quiet) notify(previous);
            return;
        }
        originReportsPending = false;
        const previousDeclarations = installedByMachineId;
        const previousReportedHomes = reportedHomeByMachineId;
        if (reportedMachines !== availabilityInputs?.reportedMachines) {
            reportedMachines = availabilityInputs?.reportedMachines;
            reportedHomeByMachineId = new Map(reportedMachines?.map(({ machineId, serverIdentityId }) => [machineId, serverIdentityId]));
        }
        const nextIdentityBasis = [sources.activeServerId, sources.serverProfilesGeneration];
        if (nextIdentityBasis.some((value, index) => value !== identityBasis[index]) || identityBasis.length === 0) {
            activeServerIdentity = resolvePortableServerIdentityForRoutingId(sources.activeServerId) ?? undefined;
            identityBasis = nextIdentityBasis;
        }
        const reportedMaterializations = availabilityInputs?.materializations ?? NO_MATERIALIZATIONS;
        const materializations = shallow(previous.executionOriginMaterializations, reportedMaterializations)
            ? previous.executionOriginMaterializations : reportedMaterializations;
        const plugins = availabilityInputs?.installedPlugins;
        if (plugins !== installedInput) {
            const previousPlugins = new Map(installedInput?.map(plugin => [plugin.pluginId, plugin]));
            const nextPlugins = new Map(plugins?.map(plugin => [plugin.pluginId, plugin]));
            const dirtyMachines = new Set<string>();
            // Availability reconciles installation groups by plugin before
            // publishing. Reopen only changed groups, then update their Machines.
            for (const pluginId of new Set([...previousPlugins.keys(), ...nextPlugins.keys()])) {
                const previousPlugin = previousPlugins.get(pluginId);
                const nextPlugin = nextPlugins.get(pluginId);
                if (previousPlugin === nextPlugin) continue;
                const before = installationsByMachine(previousPlugin);
                const after = installationsByMachine(nextPlugin);
                for (const machineId of new Set([...before.keys(), ...after.keys()])) {
                    const rows = after.get(machineId);
                    if (shallow(before.get(machineId), rows)) continue;
                    let groups = installationGroupsByMachine.get(machineId);
                    if (!groups) installationGroupsByMachine.set(machineId, groups = new Map());
                    if (rows) groups.set(pluginId, rows);
                    else groups.delete(pluginId);
                    dirtyMachines.add(machineId);
                }
            }
            let machines: Map<string, InstalledMachineDeclarations> | undefined;
            for (const machineId of dirtyMachines) {
                const groups = installationGroupsByMachine.get(machineId)!;
                const old = installedByMachineId.get(machineId);
                if (groups.size === 0) {
                    installationGroupsByMachine.delete(machineId);
                    (machines ??= new Map(installedByMachineId)).delete(machineId);
                    continue;
                }
                const models: PluginUiProjectionModel[] = [];
                const completeUiPluginIds = new Set<string>();
                const materializationsByPluginId: Record<string, PluginMachineMaterializationV1> = {};
                let serverIdentityId = '';
                let hasUnprovenDeclarations = false;
                // The Availability reader publishes plugin groups in code-unit
                // order. Preserve that order regardless of which group was edited.
                for (const pluginId of [...groups.keys()].sort()) for (const row of groups.get(pluginId)!) {
                    const report = row.materialization;
                    models.push(row.uiModel);
                    if (row.uiDeclarationState === 'known') completeUiPluginIds.add(pluginId);
                    materializationsByPluginId[pluginId] = report;
                    serverIdentityId = report.serverIdentityId;
                    hasUnprovenDeclarations ||= row.uiDeclarationState === 'preparing';
                }
                const unchanged = old && old.serverIdentityId === serverIdentityId
                    && old.hasUnprovenDeclarations === hasUnprovenDeclarations
                    && shallow(old.models, models)
                    && shallow(old.completeUiPluginIds, completeUiPluginIds)
                    && shallow(old.materializationsByPluginId, materializationsByPluginId);
                if (!unchanged) (machines ??= new Map(installedByMachineId)).set(machineId, Object.freeze({
                    models: Object.freeze(models), completeUiPluginIds,
                    materializationsByPluginId: Object.freeze(materializationsByPluginId),
                    serverIdentityId, hasUnprovenDeclarations,
                }));
            }
            if (machines) installedByMachineId = machines;
            installedInput = plugins;
        }
        const nextTargetBasis = [sources.activeServerId, sources.onlineMachineIds, materializations, sources.activeInventoryLoaded, accountLifetime];
        let targets = previous.projectionTargets;
        if (nextTargetBasis.length !== targetBasis.length || nextTargetBasis.some((value, index) => value !== targetBasis[index])) {
            const retainedIds = !sources.activeInventoryLoaded && accountLifetime?.isCurrent()
                ? Object.values(loadPluginUiProjectionWarmCacheEntries(accountLifetime.scope.serverId, accountLifetime.scope.accountId)).map(entry => entry.machineId) : NO_IDS;
            const nextTargets = resolveAppShellPluginProjectionTargets({ activeServerId: sources.activeServerId,
                onlineMachineIds: sources.onlineMachineIds, materializationMachineIds: materializations.map(value => value.machineId), retainedMachineIds: retainedIds });
            if (nextTargets.length !== targets.length || nextTargets.some((target, index) => target.machineId !== targets[index]?.machineId || target.serverId !== targets[index]?.serverId)) {
                const previousTargets = new Map(targets.map(target => [target.machineId, target]));
                targets = Object.freeze(nextTargets.map(target => {
                    const held = previousTargets.get(target.machineId);
                    return held && held.serverId === target.serverId ? held : target;
                }));
            }
            targetBasis = nextTargetBasis;
        }
        const eligible = targets === previous.projectionTargets ? undefined : new Set(targets.map(target => target.machineId));
        let currentness = machineReports;
        let membershipChanged = false;
        if (eligible) {
            const removed = [...machineReports].filter(([id]) => !eligible.has(id));
            if (removed.length > 0) {
                const retained = new Map(machineReports);
                for (const [id] of removed) {
                    retained.delete(id);
                    membershipChanged = updateReportedPluginSupply(beforeReports.get(id)) || membershipChanged;
                }
                currentness = retained;
            }
        }
        for (const machineId of changedMembers) {
            if (!currentness.has(machineId)) continue;
            membershipChanged = updateReportedPluginSupply(beforeReports.get(machineId), currentness.get(machineId)) || membershipChanged;
        }
        if (materializations !== previous.executionOriginMaterializations || installedByMachineId !== previousDeclarations) {
            sourcePluginIds = [...new Set([...materializations.map(value => value.pluginId),
                ...(plugins ?? []).map(plugin => plugin.pluginId)])];
            membershipChanged = true;
        }
        const pluginIds = membershipChanged
            ? retainPluginIds(previous.executionOriginPluginIds, sourcePluginIds, reportedPluginSupply)
            : previous.executionOriginPluginIds;
        const admitted = new Set(pluginIds);
        if ([...originReports.keys()].some(id => !admitted.has(id))) {
            originReports = new Map([...originReports].filter(([id]) => admitted.has(id)));
            if ([...selections.keys()].some(id => !admitted.has(id))) {
                selections = new Map([...selections].filter(([id]) => admitted.has(id)));
            }
            if ([...explicitSelections.keys()].some(id => !admitted.has(id))) {
                explicitSelections = new Map([...explicitSelections].filter(([id]) => admitted.has(id)));
            }
        }
        // Each report owns one plugin's admissions. Replacing it must not
        // republish sibling Machines or walk the other plugins' origin facts.
        if (groupedOriginReports !== originReports) {
            const changedMachines = new Map<string, Map<string, readonly PluginMachineExecutionOriginV1[]>>();
            const editMachine = (machineId: string) => {
                let plugins = changedMachines.get(machineId);
                if (!plugins) {
                    plugins = new Map(selectableByMachine.get(machineId)?.byPlugin);
                    changedMachines.set(machineId, plugins);
                }
                return plugins;
            };
            for (const id of new Set([...groupedOriginReports.keys(), ...originReports.keys()])) {
                const before = groupedOriginReports.get(id);
                const report = originReports.get(id);
                if (before?.selectableOrigins === report?.selectableOrigins) continue;
                for (const origin of before?.selectableOrigins ?? []) editMachine(getPluginMachineExecutionOriginRef(origin).machineId).delete(id);
                const grouped = new Map<string, PluginMachineExecutionOriginV1[]>();
                for (const origin of report?.selectableOrigins ?? []) {
                    const machineId = getPluginMachineExecutionOriginRef(origin).machineId;
                    const supplying = grouped.get(machineId) ?? [];
                    supplying.push(origin);
                    grouped.set(machineId, supplying);
                }
                for (const [machineId, origins] of grouped) editMachine(machineId).set(id, Object.freeze(origins));
            }
            const next = new Map(selectableByMachine);
            for (const [machineId, byPlugin] of changedMachines) {
                if (byPlugin.size === 0) { next.delete(machineId); continue; }
                const origins = Object.freeze([...byPlugin].sort(([left], [right]) => compareCodeUnits(left, right)).flatMap(([, origins]) => origins));
                const previous = selectableByMachine.get(machineId);
                next.set(machineId, { byPlugin, origins: previous?.origins.length === origins.length
                    && origins.every((origin, index) => origin === previous.origins[index]) ? previous.origins : origins });
            }
            selectableByMachine = next;
            groupedOriginReports = originReports;
        }
        const prepareColdDeclarations = targets.length > 1 ? createInstalledPluginUiProjectionDeclarationBatch() : undefined;
        const nextMembers = targets.map(target => {
            const old = membersByMachineId.get(target.machineId);
            const current = currentness.get(target.machineId);
            const declaration = installedByMachineId.get(target.machineId);
            const serverIdentityId = declaration?.serverIdentityId ?? activeServerIdentity;
            const reportedHome = reportedHomeByMachineId.get(target.machineId);
            const selectableExecutionOrigins = selectableByMachine.get(target.machineId)?.origins;
            if (old && old.serverId === target.serverId && old.serverIdentityId === serverIdentityId
                && old.selectableExecutionOrigins === selectableExecutionOrigins
                && reportedHome === previousReportedHomes.get(target.machineId)
                && (installedByMachineId === previousDeclarations || declaration === previousDeclarations.get(target.machineId))
                && !changedMembers.has(target.machineId)) return old;
            let merge = machineMerges.get(target.machineId);
            if (!merge) { merge = createInstalledPluginUiProjectionPublication(); machineMerges.set(target.machineId, merge); }
            // Held plugin slices (a mounted surface's, the Session's) present those plugins
            // while the Machine's catalogue stays establishing: others are not loaded, never absent.
            const { projection: presentedProjection, presentedPluginIds } = selectPresentedPluginUiProjection(current);
            const read = current?.phase === 'establishing' ? current.installedPackagesProjection ?? null : null;
            const registrySourcesRead = !presentedPluginIds && current?.registrySourcesCurrent === true;
            const skillsRead = !presentedPluginIds && current?.skillsCurrent === true;
            const themesRead = !presentedPluginIds && current?.themesCurrent === true && read !== null
                && (Object.keys(read.themesById).length > 0 || Object.keys(presentedProjection?.themesById ?? {}).length > 0);
            const listExtensionsRead = current?.listExtensionsCurrent === true && read !== null
                && (Object.keys(read.listExtensionsById).length > 0 || Object.keys(presentedProjection?.listExtensionsById ?? {}).length > 0);
            const currentPresentationSections = read ? current?.currentPresentationSections : undefined;
            const presentation = read && (registrySourcesRead || skillsRead || themesRead || listExtensionsRead || currentPresentationSections)
                ? withReadPresentationFamilies(presentedProjection, read, registrySourcesRead, skillsRead, themesRead, listExtensionsRead,
                    currentPresentationSections)
                : presentedProjection;
            // The last theme demand can leave when its installation is withdrawn.
            // An exact Home report retires cached themes even without another theme section read.
            const themesAdmitted = reportedHome && (!serverIdentityId || reportedHome === serverIdentityId)
                ? withdrawUninstalledThemes(presentation, declaration?.materializationsByPluginId) : presentation;
            const member: PluginUiProjectionUnionMember = {
                machineId: target.machineId, serverId: target.serverId,
                serverIdentityId,
                materializationsByPluginId: declaration?.materializationsByPluginId,
                selectableExecutionOrigins,
                projection: merge.publish(declaration?.models ?? NO_MODELS, themesAdmitted,
                    declaration?.materializationsByPluginId, undefined, declaration?.completeUiPluginIds, prepareColdDeclarations),
                ...(presentedPluginIds ? { currentPluginIds: presentedPluginIds } : {}),
                ...(current?.phase === 'establishing' && current.mountedPresentationPluginIds
                    ? { mountedPresentationPluginIds: current.mountedPresentationPluginIds } : {}),
                ...(currentPresentationSections ? { currentPresentationSections } : {}),
                phase: current?.phase === 'unavailable' || current?.phase === 'retainedOffline' ? current.phase
                    : current?.pluginUiProjection?.generation == null && declaration?.hasUnprovenDeclarations ? 'establishing' : current?.phase ?? 'establishing',
                unavailableReasonCode: current?.unavailableReasonCode, interactionEnabled: current?.interactionEnabled ?? false,
            };
            return old && shallow(old, member) ? old : member;
        });
        if (eligible) for (const id of machineMerges.keys()) if (!eligible.has(id)) machineMerges.delete(id);
        const members = unionMembers.length === nextMembers.length && nextMembers.every((member, index) => member === unionMembers[index])
            ? unionMembers : Object.freeze(nextMembers);
        if (unionMembers !== members) {
            unionMembers = members;
            membersByMachineId = new Map(members.map(member => [member.machineId, member]));
        }
        const accountCensusPending = accountLifetime !== null
            && (availabilityInputs === null || availabilityInputs.namedInventoryOnly === true);
        const projectionUnion = settleAppShellProjectionAvailability(union.publish(members, selections),
            availabilityInputs?.unavailableReasonCode, previous.projectionUnion, accountCensusPending);
        const accountUiProjection = sources.hostBundledUiEnabled ? availabilityInputs?.accountUiProjection ?? null : null;
        const pluginUiProjection = accountMerge.publish(accountUiProjection ? [accountUiProjection] : NO_MODELS,
            projectionUnion.pluginUiProjection, undefined, explicitSelections);
        const nextCandidateMembers = members.map(member => {
            const packages = currentness.get(member.machineId)?.installedPackagesProjection;
            if (!packages) { candidateMembersByMachineId.delete(member.machineId); return member; }
            const held = candidateMembersByMachineId.get(member.machineId);
            if (held?.member === member && held.packages === packages) return held.candidate;
            const merge = held?.merge ?? createInstalledPluginUiProjectionPublication();
            const declaration = installedByMachineId.get(member.machineId);
            const candidate: PluginUiProjectionUnionMember = { ...member, phase: 'current', unavailableReasonCode: undefined,
                interactionEnabled: true, projection: merge.publish(declaration?.models ?? NO_MODELS, packages,
                    declaration?.materializationsByPluginId, undefined, declaration?.completeUiPluginIds) };
            candidateMembersByMachineId.set(member.machineId, { member, packages, candidate, merge });
            return candidate;
        });
        if (eligible) for (const id of candidateMembersByMachineId.keys()) if (!eligible.has(id)) candidateMembersByMachineId.delete(id);
        if (candidateMembers.length !== nextCandidateMembers.length || nextCandidateMembers.some((member, index) => member !== candidateMembers[index])) {
            candidateMembers = nextCandidateMembers.every((member, index) => member === members[index]) ? members : Object.freeze(nextCandidateMembers);
        }
        const skillSourceIdentity = skills.publish(pluginUiProjection);
        const destinationSurfacePlacements = previous.pluginUiProjection?.surfacePlacementsById === pluginUiProjection?.surfacePlacementsById
            ? previous.destinationSurfacePlacements
            : pluginUiProjection ? selectPluginDestinationSurfacePlacements(pluginUiProjection) : NO_DESTINATION_PLACEMENTS;
        const settingsPages = previous.pluginUiProjection?.settingsPagesById === pluginUiProjection?.settingsPagesById
            ? previous.settingsPages
            : pluginUiProjection ? Object.freeze(Object.values(pluginUiProjection.settingsPagesById)) : NO_SETTINGS_PAGES;
        const connectedAccountResolution = publishConnectedAccounts(targets, currentness, admitted, accountLifetime, true);
        const candidatePluginIds = originDemand.size + descriptorOriginDemand.size === 0 ? NO_IDS
            : [...new Set([...originDemand.keys(), ...descriptorOriginDemand])].filter(id => admitted.has(id));
        const candidateFactsByPluginId = candidates.publish(pluginUiProjection, candidateMembers, candidatePluginIds,
            projectionUnion.establishingExecutionTargetsByPluginId);
        // A Machine owes its registry sources until it answers them (registry read or a current catalogue) or settles.
        const owing = targets.filter(target => {
            const report = currentness.get(target.machineId);
            return membersByMachineId.get(target.machineId)?.phase === 'establishing'
                && report?.phase !== 'current' && report?.registrySourcesCurrent !== true;
        });
        const registrySourcesPendingTargets = owing.length === 0 ? NO_TARGETS
            : owing.length === previous.registrySourcesPendingTargets.length
                && owing.every((target, index) => target === previous.registrySourcesPendingTargets[index])
                ? previous.registrySourcesPendingTargets : Object.freeze(owing);
        const registrySourcesPending = accountCensusPending || owing.length > 0;
        const next: AppShellPluginUiProjectionSnapshot = Object.freeze({ accountLifetime, activeServerId: sources.activeServerId, accountUiProjection,
            accountCensusPending,
            executionOriginMaterializations: materializations, executionOriginPluginIds: pluginIds, projectionTargets: targets,
            currentnessForActiveAccountByMachineId: currentness, projectionUnion, pluginUiProjection,
            mountedActionProjections: previous.mountedActionProjections, skillSourceIdentity,
            destinationSurfacePlacements, settingsPages, candidateFactsByPluginId, connectedAccountResolution,
            executionOriginReportsByPluginId: originReports,
            registrySourcesPending, registrySourcesPendingTargets });
        if ((Object.keys(next) as (keyof AppShellPluginUiProjectionSnapshot)[]).every(key => next[key] === previous[key])) return;
        snapshot = next;
        if (!quiet) notify(previous);
    }

    const publication: AppShellPluginUiProjectionPublication = {
        publishMountedActions(owner, lifetime, source) {
            const previous = mountedActions.get(owner);
            if (!source) {
                if (!previous || previous.lifetime !== lifetime) return;
                previous.retirement.dispose();
                mountedActions.delete(owner);
                publishMountedActionSources();
                return;
            }
            // A routed Host lifetime is independent of AppShell's active
            // lifetime. Both must be live and address the same exact Home/Account.
            if (!lifetime?.isCurrent() || !sources?.accountLifetime?.isCurrent()
                || !areServerAccountScopesEqual(lifetime.scope, sources.accountLifetime.scope)) return;
            if (previous?.source === source && previous.lifetime === lifetime) return;
            const retirement = previous?.lifetime === lifetime ? previous.retirement : lifetime.onRetire(() => {
                if (mountedActions.get(owner)?.lifetime !== lifetime) return;
                mountedActions.delete(owner);
                publishMountedActionSources(true);
            });
            if (previous?.retirement !== retirement) previous?.retirement.dispose();
            mountedActions.set(owner, { source, lifetime, retirement });
            publishMountedActionSources();
        },
        publishSources(next: AppShellPluginUiProjectionSources) {
            if (!isCurrent(next.accountLifetime)) return;
            if (sources && (Object.keys(next) as (keyof AppShellPluginUiProjectionSources)[]).every(key => next[key] === sources![key])) return;
            const previous = unnotifiedPrevious ?? snapshot;
            const previousSources = sources;
            const sameScope = previousSources !== null
                && previousSources.accountLifetime === next.accountLifetime && previousSources.activeServerId === next.activeServerId;
            const batchHydration = sameScope && (previous.accountCensusPending || !previousSources.activeInventoryLoaded);
            if (!sameScope) {
                retirement?.dispose();
                resetDerived();
                const lifetime = next.accountLifetime;
                if (lifetime?.isCurrent()) {
                    void preparePluginUiProjectionWarmCacheEntries(lifetime.scope.serverId, lifetime.scope.accountId)?.then(() => {
                        if (sources?.accountLifetime !== lifetime || !lifetime.isCurrent() || sources.activeInventoryLoaded) return;
                        targetBasis = [];
                        publishDerived(false, true);
                    });
                }
                retirement = next.accountLifetime?.onRetire(() => {
                    if (sources?.accountLifetime !== next.accountLifetime) return;
                    const previous = snapshot;
                    sources = null;
                    resetDerived();
                    // Account capture may retire an owner during another React render.
                    queueMicrotask(() => notify(previous));
                });
            }
            sources = next;
            // Admit the source basis synchronously. During hydration, notify once
            // with the rest of this turn's Machine reports.
            publishDerived(batchHydration, true);
            if (batchHydration && snapshot !== previous) {
                unnotifiedPrevious = previous;
                schedulePublication();
            }
        },
        publishMachineCurrentness(machineId: string, accountLifetime: ActiveServerAccountScopeLifetime | null, currentness: PluginUiProjectionCurrentness) {
            if (!sources || sources.accountLifetime !== accountLifetime || !isCurrent(accountLifetime)
                || currentness.serverId !== sources.activeServerId || !membersByMachineId.has(machineId)) return;
            const current = snapshot.currentnessForActiveAccountByMachineId.get(machineId);
            let next = currentness;
            if (current && current.accountLifetime === currentness.accountLifetime) {
                if (shallow(current, currentness)) {
                    pendingMachineReports.delete(machineId);
                    return;
                }
                const { presentedPluginIds } = currentness;
                const incoming = current.presentedPluginIds && presentedPluginIds && shallow(current.presentedPluginIds, presentedPluginIds)
                    ? { ...currentness, presentedPluginIds: current.presentedPluginIds }
                    : currentness;
                // Reconcile the Machine's report before exposing it in the external-store
                // snapshot. The union's sharing only protects its own derived outputs.
                next = retainPluginUiProjectionValue(current, incoming) as PluginUiProjectionCurrentness;
                if (next === current) {
                    pendingMachineReports.delete(machineId);
                    return;
                }
            }
            pendingMachineReports.set(machineId, next);
            schedulePublication();
        },
        publishExecutionOrigin(pluginId: string, accountLifetime: ActiveServerAccountScopeLifetime | null, origin: PluginMachineExecutionOriginV1 | null,
            selectableOrigins: readonly PluginMachineExecutionOriginV1[], hasStoredTarget = false, loading = false) {
            if (!sources || sources.accountLifetime !== accountLifetime || !isCurrent(accountLifetime)) return;
            // The pending Machine wave may introduce this plugin. The shared
            // derivation filters reports against the resulting admitted set.
            if (!snapshot.executionOriginPluginIds.includes(pluginId) && pendingMachineReports.size === 0) return;
            const current = originReports.get(pluginId);
            const sameOrigin = current?.origin === origin;
            if (current?.accountLifetime === accountLifetime && sameOrigin && (current.hasStoredTarget === true) === hasStoredTarget
                && (current.loading === true) === loading
                && (current.selectableOrigins?.length ?? 0) === selectableOrigins.length
                && selectableOrigins.every((candidate, index) => candidate === current.selectableOrigins![index])) return;
            originReports = new Map(originReports).set(pluginId, Object.freeze({ accountLifetime, origin, selectableOrigins, hasStoredTarget, loading }));
            if (!sameOrigin && (current?.origin || origin)) {
                const next = new Map(selections);
                if (origin) next.set(pluginId, origin);
                else next.delete(pluginId);
                selections = next;
            }
            if ((!sameOrigin || (current?.hasStoredTarget === true) !== hasStoredTarget)
                && ((current?.hasStoredTarget && current.origin) || (hasStoredTarget && origin))) {
                const next = new Map(explicitSelections);
                if (hasStoredTarget && origin) next.set(pluginId, origin);
                else next.delete(pluginId);
                explicitSelections = next;
            }
            scheduleOriginDerivation();
        },
        withdrawExecutionOriginReport(pluginId, lifetime, serverId) {
            if (!sources || sources.accountLifetime !== lifetime || sources.activeServerId !== serverId) return;
            if (dropOriginReport(pluginId)) scheduleOriginDerivation();
        },
        acquireExecutionOriginDemand(pluginId) {
            const count = originDemand.get(pluginId) ?? 0;
            originDemand.set(pluginId, count + 1);
            if (count === 0) scheduleOriginDerivation();
            return () => {
                const remaining = originDemand.get(pluginId);
                if (remaining === undefined) return;
                if (remaining > 1) originDemand.set(pluginId, remaining - 1);
                else {
                    originDemand.delete(pluginId);
                    // Keep the report until its producer actually unmounts. React can retain the
                    // producer while a surface and a launcher hand off demand in one render.
                    scheduleOriginDerivation();
                }
            };
        },
        prepareExecutionOriginSelection(pluginId, lifetime) {
            const release = publication.acquireExecutionOriginDemand(pluginId);
            return new Promise(resolve => {
                const settle = () => {
                    const current = publication.getSnapshot();
                    if (current.accountLifetime !== lifetime) {
                        originSelectionWaiters.delete(settle);
                        release();
                        resolve(null);
                    } else if (!current.accountCensusPending
                        && (!current.candidateFactsByPluginId.has(pluginId) || originReports.has(pluginId))) {
                        originSelectionWaiters.delete(settle);
                        resolve({ snapshot: current, release });
                    }
                };
                originSelectionWaiters.add(settle);
                settle();
            });
        },
        readExecutionOriginCandidates(pluginId) {
            if (!sources || !isCurrent(sources.accountLifetime)) return null;
            derivePendingReports(true);
            return snapshot.executionOriginPluginIds.includes(pluginId) ? candidates.read(pluginId) : null;
        },
        readMachineActionProjection({ machineId, identity }) {
            const current = publication.getSnapshot().pluginUiProjection;
            const action = createPluginUiProjectedActionResolver(current?.actionsById)(identity);
            if (action && (readPluginUiAccountExecutableOrigin(action)
                || readPluginUiContributionOrigin(action)?.machineId === machineId)) return current;
            const member = membersByMachineId.get(machineId);
            return member ? projectMachinePluginUiAction(member, identity) : null;
        },
        isAccountUiProjectionPending: projection =>
            sources?.hostBundledUiEnabled === true && snapshot.accountUiProjection !== projection,
        getSnapshot: () => {
            if (!sources || !isCurrent(sources.accountLifetime)) return EMPTY_SNAPSHOT;
            derivePendingReports(true);
            return snapshot;
        },
        readActiveServerId: () => (sources && isCurrent(sources.accountLifetime) ? snapshot : EMPTY_SNAPSHOT).activeServerId,
        subscribe(listener: () => void, scope?: 'committed') { listeners.set(listener, scope); return () => { listeners.delete(listener); }; },
        dispose() {
            retirement?.dispose();
            retirement = undefined;
            sources = null;
            originDemand.clear();
            resetDerived();
            for (const settle of originSelectionWaiters) settle();
            listeners.clear();
        },
    };
    return publication;
}
