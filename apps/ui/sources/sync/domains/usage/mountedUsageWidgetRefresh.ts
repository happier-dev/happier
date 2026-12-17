import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageBuiltinWidgetIdV1, WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/** A published address for the mounted model's existing refresh, with no read of its own. */
type MountedUsageWidgetRefresh = Readonly<{
    ref: WidgetInstanceRefV1;
    id: UsageBuiltinWidgetIdV1;
    viewer: ServerAccountScope;
    isCurrent(): boolean;
    refresh(context: ActionExecutorContext): Promise<ActionExecuteResult | void>;
}>;
const mounted = new Set<MountedUsageWidgetRefresh>();

export function registerMountedUsageWidgetRefresh(owner: MountedUsageWidgetRefresh): () => void {
    mounted.add(owner);
    return () => { mounted.delete(owner); };
}

export function readMountedUsageWidgetRefresh(ref: WidgetInstanceRefV1, id: UsageBuiltinWidgetIdV1,
    viewer: ServerAccountScope): MountedUsageWidgetRefresh | undefined {
    const { serverId, ...surface } = ref.surface;
    const matches = [...mounted].filter(owner => {
        if (owner.ref.instanceId !== ref.instanceId || owner.id !== id || !areServerAccountScopesEqual(owner.viewer, viewer)) return false;
        const { serverId: mountedServerId, ...mountedSurface } = owner.ref.surface;
        return areServerProfileIdentifiersEquivalent(serverId, mountedServerId)
            && sameStrictJsonValue(surface, mountedSurface) && owner.isCurrent();
    });
    if (matches.length !== 1) return undefined;
    const owner = matches[0]!;
    return { ...owner, isCurrent: () => mounted.has(owner) && owner.isCurrent() };
}
