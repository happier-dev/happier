import * as React from 'react';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { useRegistryCuration, type RegistryCuration } from '@/registries/useRegistrySuggestions';
import { matchRegistryProjectSuggestions, type RegistryProjectSuggestion } from '@/registries/registryProjectSuggestions';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import type { StoreDemand } from './catalog/storeKinds';
import { useAdmittedStoreProject } from '@/components/settings/plugins/model/useStoreProjectScope';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { REGISTRY_SOURCE_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';

/** Discover and Store browsing views present contributed kinds, registry sources, plugin UI, and Resources. */
export const STORE_DISCOVER_SECTIONS = [
    'familiesById.storeKinds',
    ...REGISTRY_SOURCE_PROJECTION_SECTIONS,
    'familiesById.pluginUi',
    'resourcesById',
] as const;

type StoreDiscoverInput = Readonly<{
    demand: StoreDemand;
    sourceIds?: readonly string[];
    sections?: readonly string[];
    lifetime?: ServerAccountScopeLifetime;
    project: QualifiedProjectKeyV1 | null;
}>;

type StoreDiscoverState = Readonly<{
    curation: RegistryCuration;
    suggestions: readonly RegistryProjectSuggestion[];
    /** The read owner's presentation decision also owns demand for the displayed choices' summaries. */
    presented: boolean;
    /** Every admitted catalog read settled without a failure: the one completeness decision Store pages read. */
    complete: boolean;
}>;

/** Discover's single catalog acquisition and held-fact binding. */
export function useStoreDiscover(props: StoreDiscoverInput) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = props.lifetime ?? activeLifetime;
    const visible = useLayoutPresentationActive();
    const presented = props.demand.presented && visible && !!lifetime?.isCurrent();
    const { project } = useAdmittedStoreProject(presented ? props.project : null);
    const curation = useRegistryCuration({ sourceIds: props.sourceIds, scope: props.lifetime?.scope }, presented);
    const mappings = curation.curation.some(page => (page.discovery.suggestions?.length ?? 0) > 0);
    const refs = useProjectAccountRows(rows => lifetime?.isCurrent()
        && areServerAccountScopesEqual(rows?.scope, lifetime.scope)
        ? readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) : undefined,
    presented && mappings && project !== null);
    // Matching runs per render (it reads the live server-profile projection); an equal result keeps its identity, so
    // a curation publication that changes no suggestion leaves the shelves that read them still.
    const retained = React.useRef<readonly RegistryProjectSuggestion[] | undefined>(undefined);
    const suggestions = retainDeep(retained.current, matchRegistryProjectSuggestions(curation.curation,
        project, refs, workspaceRefResolutionContextV1()));
    React.useEffect(() => { retained.current = suggestions; });
    const complete = !curation.loading && !curation.error && curation.sourceFailures.length === 0;
    const projectionDemand = <PluginSurfaceProjectionDemand accountScope={lifetime?.scope ?? null} enabled={presented}
        presents="allInstallations" sections={props.sections ?? STORE_DISCOVER_SECTIONS} />;
    return { curation, suggestions, complete, presented, projectionDemand };
}

export function StoreDiscover(props: StoreDiscoverInput & Readonly<{
    children: (state: StoreDiscoverState) => React.ReactNode;
}>): React.ReactNode {
    const { projectionDemand, ...state } = useStoreDiscover(props);
    return <>{projectionDemand}{props.children(state)}</>;
}
