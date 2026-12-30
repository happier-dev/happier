import * as React from 'react';

import type { DeploymentReadDemandV1, DeploymentReadFailureV1, DeploymentVersionChangesPageV1 } from '@happier-dev/deployments';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { readDeploymentEnvironmentDeployNames } from '../deploymentReadTransport';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentChangesRead, useDeploymentNamedEnvironments } from '../useDeploymentReads';
import { createDeploymentVersionActions } from './deploymentVersionActionDispatch';
import type { DeploymentChangeView, DeploymentClosedEnvironmentView, DeploymentVersionActions, DeploymentVersionDraftView } from './deploymentVersionViews';

export type DeploymentChangesResult = Readonly<{
    status: 'loading' | 'ready' | 'denied' | 'unavailable';
    items: readonly DeploymentChangeView[];
    drafts: readonly DeploymentVersionDraftView[];
    closedEnvironments: readonly DeploymentClosedEnvironmentView[];
    /** Closed Environments whose names are still on their way. */
    openingEnvironmentIds: readonly string[];
    code: string | null;
    failure: DeploymentReadFailureV1 | null;
    retry(): Promise<void>;
    refresh(): Promise<void>;
}>;

const EMPTY_CHANGES: readonly DeploymentChangeView[] = Object.freeze([]);
const EMPTY_DRAFTS: readonly DeploymentVersionDraftView[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);
const EMPTY_DEPLOY_NAMES: ReadonlyMap<string, readonly string[]> = new Map();
const EMPTY_CLOSED: readonly DeploymentClosedEnvironmentView[] = Object.freeze([]);
const PARTIAL_CONTENT: DeploymentReadFailureV1 = Object.freeze({ code: 'deployment_content_unavailable', retryable: true });

export function useDeploymentChanges(lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId }: Readonly<{ projectSourceId: string | null }>, demand: DeploymentReadDemandV1): DeploymentChangesResult {
    const { controller } = useDeploymentProject(lifetime, projectSourceId, demand);
    const { snapshot, refresh } = useDeploymentChangesRead(controller, demand);
    const closedIds = snapshot.value?.closedEnvironmentIds ?? EMPTY_IDS;
    const items = snapshot.value?.items ?? EMPTY_CHANGES;
    const drafts = snapshot.value?.drafts ?? EMPTY_DRAFTS;
    const titleIds = React.useMemo(() => {
        const ids = new Set(closedIds);
        for (const change of items) {
            for (const row of change.environments) {
                if (row.environmentName === row.environmentId) ids.add(row.environmentId);
            }
        }
        for (const draft of drafts) {
            if (draft.environmentName === draft.environmentId) ids.add(draft.environmentId);
        }
        return ids.size === closedIds.length ? closedIds : [...ids];
    }, [closedIds, items, drafts]);
    const named = useDeploymentNamedEnvironments(controller, titleIds, demand);
    const previous = React.useRef<{ controller: typeof controller; items: typeof items; drafts: typeof drafts } | undefined>(undefined);
    const namedRows = React.useMemo(() => {
        if (!named?.length) return { items, drafts };
        const titles = new Map(named.map(row => [row.environment.id, row.title]));
        function withTitle<T extends { environmentId: string; environmentName: string }>(row: T): T {
            const title = titles.get(row.environmentId);
            return title && row.environmentName === row.environmentId && title !== row.environmentName
                ? { ...row, environmentName: title } : row;
        }
        const prior = previous.current?.controller === controller ? previous.current : undefined;
        return {
            items: retainDeep(prior?.items ?? items, items.map(change => {
                const environments = change.environments.map(withTitle);
                return environments.some((row, index) => row !== change.environments[index]) ? { ...change, environments } : change;
            })),
            drafts: retainDeep(prior?.drafts ?? drafts, drafts.map(withTitle)),
        };
    }, [controller, items, drafts, named]);
    React.useLayoutEffect(() => { previous.current = { controller, ...namedRows }; }, [controller, namedRows]);
    const askNames = useClosedDeploymentNames(lifetime, closedIds, demand.mounted && demand.visible && demand.focused);
    return React.useMemo(() => {
        const failure = snapshot.failure ?? (snapshot.value?.coverage === 'partial' ? PARTIAL_CONTENT : null);
        const status = failure?.code === 'deployment_access_denied' ? 'denied'
            : failure || snapshot.status === 'unavailable' ? 'unavailable'
            : snapshot.status === 'ready' ? 'ready' : 'loading';
        const closedEnvironments = status === 'denied' || !closedIds.length ? EMPTY_CLOSED
            : projectClosedDeploymentEnvironments(closedIds, named ?? [], askNames, snapshot.value?.askableVersionsByEnvironment);
        return { status, closedEnvironments, openingEnvironmentIds: status !== 'denied' && named === undefined ? closedIds : EMPTY_IDS, items: status === 'denied' ? EMPTY_CHANGES : namedRows.items,
            drafts: status === 'denied' ? EMPTY_DRAFTS : namedRows.drafts,
            failure, code: failure?.code ?? null, retry: refresh, refresh };
    }, [snapshot, refresh, closedIds, named, namedRows, askNames]);
}

function useClosedDeploymentNames(lifetime: ServerAccountScopeLifetime | null, ids: readonly string[], active: boolean) {
    const selection = JSON.stringify(ids);
    const [resolved, setResolved] = React.useState<{ lifetime: ServerAccountScopeLifetime; selection: string;
        names: ReadonlyMap<string, readonly string[]> }>();
    React.useEffect(() => {
        if (!active || selection === '[]' || !lifetime?.isCurrent()) return;
        const abort = new AbortController();
        const retirement = lifetime.onRetire(() => abort.abort());
        void readDeploymentEnvironmentDeployNames(lifetime, JSON.parse(selection), abort.signal).then(names => {
            if (names && !abort.signal.aborted && lifetime.isCurrent()) setResolved({ lifetime, selection, names });
        });
        return () => { abort.abort(); retirement.dispose(); };
    }, [lifetime, selection, active]);
    return resolved && resolved.lifetime === lifetime && resolved.selection === selection ? resolved.names : EMPTY_DEPLOY_NAMES;
}

export function useDeploymentVersionActions(lifetime: ServerAccountScopeLifetime | null, projectSourceId: string | null): DeploymentVersionActions {
    return React.useMemo(() => createDeploymentVersionActions(lifetime, projectSourceId), [lifetime, projectSourceId]);
}

export { useDeploymentAudienceChoices, useDeploymentVersionExplanation, useDeploymentVersionHistory } from './useDeploymentVersionPrivateReads';
export function projectClosedDeploymentEnvironments(
    ids: readonly string[],
    records: readonly Readonly<{ title?: string; environment: Readonly<{ id: string; protection: string }> }>[],
    names: ReadonlyMap<string, readonly string[]> = EMPTY_DEPLOY_NAMES,
    askableVersionsByEnvironment?: DeploymentVersionChangesPageV1['askableVersionsByEnvironment'],
): readonly DeploymentClosedEnvironmentView[] {
    const available = new Map(records.map(row => [row.environment.id, row]));
    return ids.flatMap(environmentId => {
        const row = available.get(environmentId);
        const askable = askableVersionsByEnvironment && Object.hasOwn(askableVersionsByEnvironment, environmentId)
            ? askableVersionsByEnvironment[environmentId] : undefined;
        return row ? [{ environmentId, environmentName: row.title ?? environmentId,
            production: row.environment.protection === 'production', askNames: names.get(environmentId) ?? EMPTY_IDS,
            ...(askable ? { askable } : {}) }] : [];
    });
}

export { loadFlagCodeLines } from './loadFlagCodeLines';
