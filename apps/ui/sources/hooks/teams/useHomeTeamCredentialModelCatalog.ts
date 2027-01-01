import * as React from 'react';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import type { PlannedSessionTeamCredentialContextV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { teamsUnavailableHomeReason, teamsUnavailableReason, type TeamsDirectoryUnavailableHome } from '@/components/settings/teams/teamsDirectoryViewState';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { presentTeamSignInRequired } from '@/components/teams/entry/teamSignInRequirement';
import type { TeamSignInOriginAddress } from '@/components/teams/entry/teamSignInHome';
import type { OptionPickerProbeState } from '@/components/sessions/pickers/OptionPickerOverlay';

import { observeTeamCredentialResourceCatalog, refreshTeamCredentialResourceCatalog } from '@/sync/engine/teams/teamsDirectoryEngine';
import { createTeamCredentialResourceCatalogSelectionReader, type TeamCredentialResourceCatalogSnapshot, subscribeTeamsSnapshots, teamCredentialResourceCatalogKey } from '@/sync/store/teams/teamsSnapshots';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { PROVIDER_DECLARATION_CONTEXT_SECTIONS, providerDeclarationContext, resolveAccountAgentTeamCredentialDemand, type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { homeTeamCredentialCatalogSelection, projectHomeCatalogSnapshots } from './homeTeamCredentialModelCatalog';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useProviderModelProjection } from '@/providers/hooks/useProviderModelProjection';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { useTeamsDirectory } from './useTeamsDirectory';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamCredentialResourceStatus, TeamCredentialResourceStatusByKey } from '@/sync/domains/teams/teamCredentialResourceStatus';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { useOpenedTeamCredentialDisplayNames } from '@/components/settings/teams/credentials/teamCredentialPrivateLabels';

export type HomeTeamCredentialModelCatalog = Readonly<{
    /** The Account on the Home whose shares these are. */
    scope: ServerAccountScope | null;
    resources: readonly TeamCredentialResourceCatalogEntryV1[];
    declarationContext: ProviderDeclarationContext;
    /** Locally opened recipient labels; wire rows remain intact for model projection. */
    displayNames: Readonly<Record<string, string | null>>;
    teamNameById: Readonly<Record<string, string>>;
    homeNameByTeamId: Readonly<Record<string, string>>;
    resourceStatusByKey: TeamCredentialResourceStatusByKey;
    current: boolean;
    /** The owning directory/catalog's cold-load or failed-read condition, never inferred from emptiness. */
    condition: Pick<TeamsDirectoryUnavailableHome, 'reason' | 'retryable'> | null;
    probe: OptionPickerProbeState | undefined;
    /** Re-reads membership discovery and observed Team catalogs through their canonical engine. */
    reload: () => Promise<void>;
}>;

const EMPTY_CATALOG_SNAPSHOTS: readonly (TeamCredentialResourceCatalogSnapshot | null)[] = Object.freeze([]);
const EMPTY_RESOURCES: readonly TeamCredentialResourceCatalogEntryV1[] = Object.freeze([]);

type RefusedTeam = Pick<Parameters<typeof presentTeamSignInRequired>[0], 'code' | 'teamId' | 'teamName' | 'accepted'>;
const EMPTY_REFUSED_TEAMS: readonly RefusedTeam[] = Object.freeze([]);

type CatalogSelection = ReturnType<typeof homeTeamCredentialCatalogSelection>;

function useObserveCatalogSelections(enabled: boolean, scope: ServerAccountScope | null, selections: readonly CatalogSelection[]) {
    const selectionKey = React.useMemo(() => scope ? JSON.stringify(selections.map(({ address, application, executionMachineId, plannedSession, includeOwnBrokeredTeamShares }) =>
        teamCredentialResourceCatalogKey(scope, address, application, executionMachineId, undefined, plannedSession, includeOwnBrokeredTeamShares))) : '', [scope, selections]);
    React.useEffect(() => {
        if (!enabled || !scope) return;
        const releases = selections.map(({ address, application, executionMachineId, plannedSession, includeOwnBrokeredTeamShares }) =>
            observeTeamCredentialResourceCatalog(scope, address, application, executionMachineId, undefined, plannedSession, includeOwnBrokeredTeamShares));
        return () => { for (const release of releases) release(); };
        // The key is the loader's identity for every observed selection.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, selectionKey]);
}

/**
 * Recipient-safe model catalog for the exact Home selected by Session authoring.
 * The Team directory owns membership discovery. The credential snapshot loader
 * owns eligibility and currentness for Account shares and Team resources. The snapshot loader gathers Account/application
 * discovery before Action admission; this hook only composes their projections.
 */
export function useHomeTeamCredentialModelCatalog(input: Readonly<{
    serverId: string | null | undefined;
    enabled: boolean;
    /** Omission requests generic resource discovery, without Agent model projection. */
    agentTargetKey?: string | null;
    /** The exact Session/Agent execution target; declarations never borrow another Machine. */
    machineId?: string | null;
    plannedSession?: PlannedSessionTeamCredentialContextV1;
    /** The selected preset's controller supplies catalog compatibility before the guest exists. */
    managedPresetCatalogControllerId?: string | null;
    /** An idle composer can use declarations already held for its Machine. */
    loadMachineDeclarations?: boolean;
    /** A mounted caller's current projection for the catalog Machine; null means not admitted. */
    declarationProjection?: PluginProjectionV2 | null;
    /** Deployment pickers may include the owner's brokered Team shares; Session pickers retain their own-only policy. */
    includeOwnBrokeredTeamShares?: true;
    /** Where a Team's own sign-in returns; a surface without an address of its own returns to the current page. */
    teamSignInOrigin?: TeamSignInOriginAddress;
}>): HomeTeamCredentialModelCatalog {
    // Embed model choices come from the admitted grant/options projection, never Account Team discovery.
    const enabled = input.enabled && !isEmbedWindowContext();
    const serverId = input.serverId?.trim() ?? '';
    const executionMachineId = input.machineId?.trim() || undefined;
    const declarationMachineId = executionMachineId ?? input.managedPresetCatalogControllerId;
    const loadDeclarations = input.declarationProjection === undefined && enabled && Boolean(input.agentTargetKey && declarationMachineId);
    const [declarationRefreshKey, setDeclarationRefreshKey] = React.useState(0);
    const declarationState = useDaemonMergedProjectionInputs({ machineId: declarationMachineId, serverId,
        enabled: loadDeclarations, load: input.loadMachineDeclarations, refreshKey: declarationRefreshKey,
        sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS });
    // A Team Preset may start for someone its managing computer isn't shared with. That computer only previews
    // declarations, so its refusal leaves the Account's own ones, as for a new computer without a Preset.
    const previewWithheld = !executionMachineId && declarationState.phase === 'error' && declarationState.failureReason === 'access-denied';
    const catalogMachineId = previewWithheld ? undefined : declarationMachineId;
    const projection = input.declarationProjection !== undefined ? input.declarationProjection
        : declarationState.phase === 'ready' ? declarationState.inputs?.pluginProjectionV2 ?? null : null;
    const declarationContext = React.useMemo(() => providerDeclarationContext(catalogMachineId, projection), [catalogMachineId, projection]);
    const awaitingDeclarations = Boolean(input.agentTargetKey && catalogMachineId && !projection);
    // One derivation (protocol owner) of the applications and services this Agent can use here.
    const demand = React.useMemo(() => input.agentTargetKey
        ? resolveAccountAgentTeamCredentialDemand(input.agentTargetKey, declarationContext) : null,
    [input.agentTargetKey, declarationContext]);
    const directory = useTeamsDirectory({ enabled: enabled && serverId !== '', serverIds: serverId ? [serverId] : [], requireComplete: true });
    const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    const scope = directory.scopes.find((candidate) => candidate.serverId === scopeServerId) ?? null;
    // Team loaders accept canonical Home addresses, not device-local route aliases.
    const rows = React.useMemo(() => directory.rows.map(row => ({ ...row,
        address: { ...row.address, serverId: resolveServerProfileScopeIdForIdentifier(row.address.serverId) },
    })), [directory.rows]);
    const applications = React.useMemo<readonly (TeamCredentialProviderApplicationQueryV1 | undefined)[]>(() => {
        // Generic Connected Account choices do not require model compatibility.
        // Unknown requirements admit no model application and keep `current` false.
        if (!demand || demand.requirements === null) return [undefined];
        return [undefined, ...demand.applications];
    }, [demand]);
    const accountSharesServerId = directory.kind === 'loading' ? undefined : scope?.serverId;
    const { catalogSelections, genericSelections, applicationSelections } = React.useMemo(() => {
        // Use the first settled membership read to coalesce the cold load.
        // An empty or failed directory still contributes the Account audience.
        const addresses = accountSharesServerId
            ? [{ serverId: accountSharesServerId, teamId: null }, ...rows.map(row => row.address)]
            : rows.map(row => row.address);
        const catalogSelections = addresses.flatMap(address => applications.map(application =>
            homeTeamCredentialCatalogSelection(address, application, executionMachineId, input.plannedSession, input.includeOwnBrokeredTeamShares)));
        return {
            catalogSelections,
            genericSelections: catalogSelections.filter(selection => !selection.application),
            applicationSelections: catalogSelections.filter(selection => selection.application),
        };
    }, [accountSharesServerId, rows, applications, executionMachineId, input.plannedSession, input.includeOwnBrokeredTeamShares]);

    // A placement change only replaces application observers. An in-flight
    // generic read still belongs to this Home and keeps its observer.
    useObserveCatalogSelections(enabled, scope, genericSelections);
    useObserveCatalogSelections(enabled, scope, applicationSelections);

    const reloadHomeCatalog = React.useCallback(async () => {
        if (!enabled) return;
        directory.refresh();
        if (!scope) return;
        await Promise.all(catalogSelections.map(({ address, application, executionMachineId, plannedSession, includeOwnBrokeredTeamShares }) =>
            refreshTeamCredentialResourceCatalog(scope, address, application, executionMachineId, undefined, plannedSession, includeOwnBrokeredTeamShares)));
    }, [directory.refresh, catalogSelections, enabled, scope]);

    const subscribeCatalogs = React.useCallback((listener: () => void) =>
        enabled ? subscribeTeamsSnapshots(listener, { scope, credentialCatalogs: catalogSelections }) : () => {},
    [enabled, scope, catalogSelections]);
    const readCatalogs = React.useMemo(() => createTeamCredentialResourceCatalogSelectionReader(
        enabled ? scope : null, catalogSelections,
    ), [enabled, scope, catalogSelections]);
    const pages = React.useSyncExternalStore(subscribeCatalogs, readCatalogs, () => EMPTY_CATALOG_SNAPSHOTS);
    const retainedCatalog = React.useRef<Readonly<{
        scope: ServerAccountScope;
        resources: readonly TeamCredentialResourceCatalogEntryV1[];
    }> | null>(null);

    const discovered = React.useMemo(() => {
        const unavailable = directory.unavailableHomes.find((home) => home.serverId === serverId);
        let condition: HomeTeamCredentialModelCatalog['condition'] = unavailable
            ? { reason: unavailable.reason, retryable: unavailable.retryable }
            : null;
        if (!enabled || !scope) {
            retainedCatalog.current = null;
            return {
                resources: EMPTY_RESOURCES,
                teamNameById: {},
                homeNameByTeamId: {},
                resourceStatusByKey: new Map<string, TeamCredentialResourceStatus>(),
                current: false,
                condition: enabled ? condition : null,
                refusedTeams: EMPTY_REFUSED_TEAMS,
                reload: reloadHomeCatalog,
            };
        }
        const teamNameById: Record<string, string> = {};
        const homeNameByTeamId: Record<string, string> = {};
        let current = directory.kind !== 'loading' && !directory.partial
            && (!demand || demand.requirements !== null);
        if (directory.kind === 'loading' && !condition) condition = { reason: 'loading', retryable: false };
        for (const row of rows) {
            teamNameById[row.address.teamId] = row.team.name;
            homeNameByTeamId[row.address.teamId] = row.homeName;
        }
        const refusedTeams = new Map<string, RefusedTeam>();
        for (const snapshot of pages) {
            const teamId = snapshot?.address.teamId;
            if (snapshot?.error?.code === 'team_authentication_required' && teamId) {
                const team = rows.find(row => row.address.teamId === teamId)?.team;
                refusedTeams.set(teamId, { code: snapshot.error.code, teamId, teamName: team?.name,
                    accepted: team?.policy.authenticationPolicy?.accepted ?? [] });
            } else if (snapshot?.error && (!condition || condition.reason === 'loading')) condition = teamsUnavailableReason(snapshot.error);
            else if (snapshot?.status !== 'ready' && !condition) condition = { reason: 'loading', retryable: false };
        }
        const projected = projectHomeCatalogSnapshots(pages, catalogSelections, demand, unavailable?.reason === 'offline');
        current = current && projected.current;
        const { resourceStatusByKey } = projected;
        // A generic source can change without altering this Agent's admitted rows.
        // Keep the actual Machine query and its subscribers on the same projection.
        const previous = retainedCatalog.current;
        const resources = projected.resources.length > 0
            ? retainKeyedRows(previous && areServerAccountScopesEqual(previous.scope, scope) ? previous.resources : null,
                projected.resources, row => `${row.teamId}:${row.id}`)
            : EMPTY_RESOURCES;
        retainedCatalog.current = { scope, resources };
        if ((!condition || condition.reason === 'loading') && !previewWithheld
            && (declarationState.phase === 'error' || declarationState.phase === 'unsupported')) {
            const kind = declarationState.phase === 'unsupported' ? 'unsupported'
                : declarationState.failureReason === 'access-denied' || declarationState.failureReason === 'authentication-required'
                    ? 'forbidden' : 'unknown';
            condition = teamsUnavailableReason({ kind, retryable: kind === 'unknown', code: declarationState.failureReason ?? null });
        }
        // A generic Home row can arrive before the Machine's Agent and Provider
        // declarations. It supplies the share, but cannot settle its models yet.
        if (!condition && awaitingDeclarations) condition = { reason: 'loading', retryable: false };
        // Each refused Team says so itself; it never hides what another source is still doing or failed to do.
        if (!condition && refusedTeams.size > 0) condition = { reason: 'sign_in_required', retryable: false };
        return Object.freeze({
            resources,
            teamNameById: Object.freeze(teamNameById),
            homeNameByTeamId: Object.freeze(homeNameByTeamId),
            resourceStatusByKey,
            current,
            condition: current ? null : condition,
            refusedTeams: refusedTeams.size > 0 ? [...refusedTeams.values()] : EMPTY_REFUSED_TEAMS,
            reload: reloadHomeCatalog,
        });
    }, [awaitingDeclarations, previewWithheld, directory.kind, directory.partial, directory.unavailableHomes, declarationState.phase, declarationState.failureReason, enabled, demand, reloadHomeCatalog, rows, scope, serverId, pages, catalogSelections]);

    const needsMachineProjection = Boolean(input.agentTargetKey && catalogMachineId
        && discovered.resources.some(resource => resource.providerModels.length > 0));
    const projectionTarget = React.useMemo(() => ({ scope, catalogMachineId, agentTargetKey: input.agentTargetKey }),
        [scope, catalogMachineId, input.agentTargetKey]);
    const [modelReload, setModelReload] = React.useState<{ target: typeof projectionTarget; pending: boolean } | null>(null);
    const currentModelReload = modelReload?.target === projectionTarget ? modelReload : null;
    const modelProjection = useProviderModelProjection({
        enabled: enabled && needsMachineProjection,
        // A Team that only waits for its sign-in has answered: the other shares' models still resolve.
        active: (discovered.current || discovered.condition?.reason === 'sign_in_required') && currentModelReload?.pending !== true,
        readOnOpenKey: currentModelReload ?? undefined,
        serverId: serverId || null,
        machineId: catalogMachineId ?? null,
        agentTargetKey: input.agentTargetKey ?? null,
        teamCredentialResources: discovered.resources,
    });
    const reload = React.useCallback(async () => {
        if (loadDeclarations && input.loadMachineDeclarations !== false && declarationState.phase === 'error') {
            setDeclarationRefreshKey(key => key + 1);
        }
        const pending = needsMachineProjection ? { target: projectionTarget, pending: true } : null;
        if (pending) setModelReload(pending);
        try {
            await reloadHomeCatalog();
        } finally {
            // A fast Home read can settle within one render. Hand its explicit demand to the Machine read either way.
            if (pending) setModelReload(current => current === pending ? { target: projectionTarget, pending: false } : current);
        }
    }, [declarationState.phase, input.loadMachineDeclarations, loadDeclarations, needsMachineProjection, projectionTarget, reloadHomeCatalog]);

    const resolvedCatalog = React.useMemo(() => {
        if (!needsMachineProjection) {
            // Account/application discovery already owns brokered model eligibility
            // before a one-off guest exists. Only native delivery needs a Machine.
            return { ...discovered, reload };
        }
        const resources = modelProjection.data?.teamCredentialResources ?? discovered.resources;
        const resolved = modelProjection.data?.teamCredentialResources !== undefined;
        const projectionCurrent = resolved && !modelProjection.loading && modelProjection.error === null;
        const current = discovered.current && projectionCurrent;
        const resourceStatusByKey = new Map(discovered.resourceStatusByKey);
        for (const resource of resources) {
            if (resource.providerModels.length === 0) continue;
            const key = `${resource.teamId}:${resource.id}`;
            const discoveredStatus = resourceStatusByKey.get(key);
            // Entitlement/Home failures retain their cause. A Machine failure
            // says nothing about the Home's reachability.
            if (discoveredStatus && discoveredStatus.kind !== 'current') continue;
            resourceStatusByKey.set(key, modelProjection.error
                ? { kind: 'failed', code: modelProjection.error.code }
                : projectionCurrent ? { kind: 'current' } : { kind: 'pending' });
        }
        return {
            ...discovered,
            resources,
            current,
            resourceStatusByKey,
            condition: modelProjection.error
                ? teamsUnavailableReason({ kind: 'unknown', retryable: modelProjection.error.retryable, code: modelProjection.error.code })
                : current ? null : discovered.condition ?? { reason: 'loading' as const, retryable: false },
            reload,
        };
    }, [discovered, modelProjection.data, modelProjection.error, modelProjection.loading, needsMachineProjection, reload]);
    const plannedSessionKey = JSON.stringify(input.plannedSession ?? null);
    const lastShown = React.useRef<{
        target: typeof projectionTarget;
        plannedSessionKey: string;
        resources: readonly TeamCredentialResourceCatalogEntryV1[];
    } | null>(null);
    React.useLayoutEffect(() => {
        if (enabled && executionMachineId && resolvedCatalog.current) {
            lastShown.current = { target: projectionTarget, plannedSessionKey, resources: resolvedCatalog.resources };
        } else if (!executionMachineId || lastShown.current?.target !== projectionTarget || resolvedCatalog.condition?.reason !== 'loading') {
            lastShown.current = null;
        }
    }, [enabled, executionMachineId, plannedSessionKey, projectionTarget, resolvedCatalog]);

    const catalog = React.useMemo(() => {
        const previous = lastShown.current;
        if (!enabled || !executionMachineId || resolvedCatalog.condition?.reason !== 'loading' || previous?.target !== projectionTarget
            || previous.plannedSessionKey === plannedSessionKey) return resolvedCatalog;

        const keyOf = (resource: TeamCredentialResourceCatalogEntryV1) => `${resource.teamId}:${resource.id}`;
        // Generic Home discovery keeps its selection across draft changes and still owns access to the share.
        const shares = new Map(pages.flatMap(page => page?.application ? []
            : (page?.data ?? []).map(resource => [keyOf(resource), resource.resourceRevision] as const)));
        const resources = new Map(resolvedCatalog.resources.map(resource => [keyOf(resource), resource]));
        const resourceStatusByKey = new Map(resolvedCatalog.resourceStatusByKey);
        for (const resource of previous.resources) {
            const key = keyOf(resource);
            const next = resources.get(key);
            if (resource.providerModels.length === 0 || shares.get(key) !== resource.resourceRevision
                || next?.readiness.kind === 'policy_denied') continue;
            resources.set(key, { ...(next ?? resource), providerModels: resource.providerModels });
            resourceStatusByKey.set(key, { kind: 'pending' });
        }
        // These are display rows. The new Home and Machine reads use only their own selection.
        return { ...resolvedCatalog, resources: [...resources.values()], resourceStatusByKey };
    }, [enabled, executionMachineId, pages, plannedSessionKey, projectionTarget, resolvedCatalog]);
    const displayNames = useOpenedTeamCredentialDisplayNames({ scope, resources: catalog.resources, enabled });
    // Read at press time: navigation is no input of the catalog.
    const routerRef = React.useRef<ReturnType<typeof useRouter> | null>(null);
    routerRef.current = useRouter();
    const { refusedTeams } = discovered;
    const origin = input.teamSignInOrigin;
    const teamSignIns = React.useMemo(() => scope ? refusedTeams.map(team => ({
        teamId: team.teamId,
        ...presentTeamSignInRequired({ ...team, serverId: scope.serverId, ...(origin ? { origin } : {}),
            navigate: href => routerRef.current?.push(href as Href) }),
    })) : [], [origin, refusedTeams, scope]);
    const probe = React.useMemo<OptionPickerProbeState | undefined>(() => {
        if (!enabled) return undefined;
        const condition = catalog.condition;
        const failed = Boolean(condition && condition.reason !== 'loading' && condition.reason !== 'sign_in_required');
        return {
            phase: condition?.reason === 'loading' ? 'loading' : 'idle',
            failed,
            ...(failed && condition ? { refreshErrorMessage: teamsUnavailableHomeReason(condition) } : {}),
            ...(teamSignIns.length > 0 ? { teamSignIns } : {}),
            ...(!condition || condition.retryable ? { onRefresh: () => { void reload(); } } : {}),
        };
    }, [catalog.condition, enabled, reload, teamSignIns]);
    return React.useMemo(() => ({ ...catalog, scope, declarationContext, displayNames, probe }), [catalog, scope, declarationContext, displayNames, probe]);
}
