import * as React from 'react';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { useProjectSources } from '@/components/projects/sources/useProjectSources';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { readProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { buildProjectGroupDisplayIndex, projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

import { projectGithubHomeWidgetPins, readGithubHomeWidgetSnapshot } from './homeWidgetGithubData';
import type { HomeWidgetSubject } from './homeWidgetData';

const noScope = { serverId: '', accountId: '' };
const noSourceRows = [] as const;

/** Uses the opened Project inventory and its Source projection. Provider reads start for installed pins. */
export function useHomeWidgetGithubSubjects(lifetime: ServerAccountScopeLifetime | null,
    privacy: HomeWidgetSubject['privacy'], pinned: ReadonlySet<string>, revision: number, active: boolean): readonly HomeWidgetSubject[] {
    const scope = lifetime?.scope ?? null;
    const rows = useProjectAccountRows(value => value, scope !== null);
    const admittedRows = rows?.status === 'ready' && scope && areServerAccountScopesEqual(scope, rows.scope) ? rows : null;
    const { state } = useProjectSources(scope ?? noScope, {
        lifetime, enabled: active && admittedRows?.workspaceRefs.some(ref => ref.source !== undefined) === true,
    });
    const sourceRows = scope ? state.rows : noSourceRows;
    const baseline = React.useRef<ReturnType<typeof projectGithubHomeWidgetPins>>([]);
    const pins = React.useMemo(() => {
        if (!scope || !admittedRows) return [];
        const groups = projectProjectListV1({ serverId: scope.serverId, workspaceRefs: admittedRows.workspaceRefs,
            organizations: admittedRows.organizations, normalizeServerId: resolveServerProfileScopeIdForIdentifier }).listedProjectGroups;
        const displays = buildProjectGroupDisplayIndex(admittedRows.workspaceRefs, admittedRows.organizations);
        const sources = new Map(sourceRows.map(source => [source.id, source]));
        return projectGithubHomeWidgetPins(scope, groups.flatMap(group => {
            const display = displays.get(projectGroupIdentityKey(group.projectKey));
            const anchor = display?.baseline;
            if (!anchor) return [];
            const source = anchor.source ? sources.get(anchor.source.sourceId) : undefined;
            const snapshot = anchor.machineId ? storage.getState().getWorkspaceScmSnapshot(workspaceScopeFromProject(anchor, anchor.rootPath)) : null;
            const context = readProjectWidgetAreaContextV1({ serverId: scope.serverId, projectRef: anchor, activeCheckout: anchor, snapshot,
                source: source && { serverId: scope.serverId, source }, authority: lifetime });
            const title = display.hasCustomLabel ? display.title : anchor.label ?? resolveWorkspacePathBasenameV1(anchor.rootPath);
            return [{ key: group.projectKey.projectKey, workspaceRefId: anchor.id, title: title ?? '',
                repository: context.target?.repository ?? null }];
        }), privacy, { ci: 'GitHub Actions', release: 'GitHub Releases' });
    }, [scope, admittedRows, sourceRows, lifetime, privacy, revision]);
    const candidates = baseline.current = retainDeep(baseline.current, pins);
    const lastDemand = React.useRef<readonly typeof candidates[number][]>([]);
    const demand = lastDemand.current = retainDeep(lastDemand.current, candidates.filter(pin => pinned.has(`status:${pin.subject.id}`)));
    const [resolved, setResolved] = React.useState<ReadonlyMap<typeof candidates[number], HomeWidgetSubject>>(new Map());
    React.useEffect(() => {
        if (!active || !lifetime?.isCurrent() || demand.length === 0) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const execute = scopedHomeActionExecutor(lifetime.scope);
        for (const pin of demand) {
            const publish = (subject: HomeWidgetSubject) => {
                if (controller.signal.aborted) return;
                setResolved(previous => new Map([...previous].filter(([key]) => demand.includes(key))).set(pin, subject));
            };
            void readGithubHomeWidgetSnapshot(pin, async (localId, input) => {
                const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                    action: { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId }, input,
                },
                    { surface: 'ui', signal: controller.signal });
                if (!result.ok) throw result;
                return result.result;
            }).then(publish, () => publish({ ...pin.subject, state: 'unreachable' }));
        }
        return () => { controller.abort(); retirement.dispose(); };
    }, [active, lifetime, demand, revision]);
    return React.useMemo(() => candidates.map(pin => pinned.has(`status:${pin.subject.id}`)
        ? resolved.get(pin) ?? pin.subject : pin.subject), [candidates, pinned, resolved]);
}
