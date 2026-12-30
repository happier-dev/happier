import * as React from 'react';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { readCurrentAppShellPluginUiProjection, subscribeCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { listPluginWidgetMetricActions } from '@/sync/domains/plugins/ui/widgetMetrics';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useActiveServerAccountScope, useMachineListForServer, useProfile } from '@/sync/store/hooks';

import type { HomeWidgetSubject } from './homeWidgetData';
import { projectHomeWidgetDatabaseProjectReads, readHomeWidgetMetricSnapshot, type HomeWidgetMetricPin,
    type HomeWidgetReadAction } from './homeWidgetMetricData';
import { readHomeWidgetMetricInventory } from './homeWidgetMetricSources';

const emptyPins: readonly HomeWidgetMetricPin[] = [];
const emptyActions = {};
const emptyAccounts = [] as const;

function bindReads(lifetime: ServerAccountScopeLifetime, signal: AbortSignal): HomeWidgetReadAction {
    const execute = scopedHomeActionExecutor(lifetime.scope);
    return async (action, input, machineId) => {
        signal.throwIfAborted();
        const result = await execute(ACTION_INVOKE_ACTION_ID_V1, { action, input }, {
            surface: 'ui', signal, ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {}),
        });
        if (!result.ok) throw result;
        return result.result;
    };
}

export function useHomeWidgetMetricSubjects(lifetime: ServerAccountScopeLifetime | null,
    privacy: HomeWidgetSubject['privacy'], pinned: ReadonlySet<string>, revision: number, active: boolean): readonly HomeWidgetSubject[] {
    const profileScope = useActiveServerAccountScope();
    const profile = useProfile(profile => ({ id: profile.id, accounts: profile.connectedAccountsV4 }), ['id', 'connectedAccountsV4']);
    const accounts = profile.id === lifetime?.scope.accountId && areServerAccountScopesEqual(profileScope, lifetime?.scope)
        ? profile.accounts ?? emptyAccounts : emptyAccounts;
    const readActions = React.useCallback(() => lifetime?.isCurrent()
        ? readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })?.actionsById ?? emptyActions
        : emptyActions, [lifetime]);
    const actionsById = React.useSyncExternalStore(subscribeCommittedAppShellPluginUiProjection, readActions, readActions);
    const projectRows = useProjectAccountRows(rows => rows?.status === 'ready' && areServerAccountScopesEqual(rows.scope, lifetime?.scope)
        ? rows.workspaceRefs : null, lifetime !== null);
    const machines = useMachineListForServer(lifetime?.scope.serverId ?? '', lifetime !== null && projectRows !== null);
    const workbenchProjectReads = React.useMemo(() => lifetime && projectRows && machines ? projectHomeWidgetDatabaseProjectReads(
        lifetime.scope, projectRows, new Map(machines.flatMap(machine => machine.installationId
            ? [[machine.id, machine.installationId] as const] : []))) : [], [lifetime, projectRows, machines]);
    const projectReadBaseline = React.useRef(workbenchProjectReads);
    const workbenchProjects = projectReadBaseline.current = retainDeep(projectReadBaseline.current, workbenchProjectReads);
    const inventory = React.useMemo(() => lifetime ? { lifetime, privacy, accounts, workbenchProjects,
        actions: listPluginWidgetMetricActions(actionsById) } : null, [lifetime, privacy, accounts, actionsById, workbenchProjects]);
    const [catalog, setCatalog] = React.useState<Readonly<{
        inventory: typeof inventory; pins: readonly HomeWidgetMetricPin[];
    }> | null>(null);
    React.useEffect(() => {
        if (!active || !inventory?.lifetime.isCurrent() || inventory.actions.length === 0) return;
        const controller = new AbortController();
        const retirement = inventory.lifetime.onRetire(() => controller.abort());
        void readHomeWidgetMetricInventory({ ...inventory, now: Date.now(), signal: controller.signal,
            invoke: bindReads(inventory.lifetime, controller.signal) }).then(pins => {
            if (!controller.signal.aborted) setCatalog({ inventory, pins });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [active, inventory]);
    const candidates = catalog?.inventory === inventory ? catalog.pins : emptyPins;
    const demand = React.useMemo(() => candidates.filter(pin => pinned.has(`metric:${pin.subject.id}`)), [candidates, pinned]);
    const [resolved, setResolved] = React.useState<ReadonlyMap<HomeWidgetMetricPin, HomeWidgetSubject>>(new Map());
    React.useEffect(() => {
        if (!active || !lifetime?.isCurrent() || demand.length === 0) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const invoke = bindReads(lifetime, controller.signal);
        const now = Date.now();
        for (const pin of demand) {
            const publish = (subject: HomeWidgetSubject) => {
                if (controller.signal.aborted) return;
                setResolved(previous => new Map([...previous].filter(([key]) => demand.includes(key))).set(pin, subject));
            };
            void readHomeWidgetMetricSnapshot(pin, now, invoke).then(publish, () => publish({ ...pin.subject, state: 'unreachable' }));
        }
        return () => { controller.abort(); retirement.dispose(); };
    }, [active, lifetime, demand, revision]);
    return React.useMemo(() => candidates.map(pin => pinned.has(`metric:${pin.subject.id}`)
        ? resolved.get(pin) ?? pin.subject : pin.subject), [candidates, pinned, resolved]);
}
