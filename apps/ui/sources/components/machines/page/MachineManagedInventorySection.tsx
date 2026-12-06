import * as React from 'react';
import { ManagedInventorySections } from '@/components/store/inventory/ManagedInventorySections';
import {
    useManagedConfiguredCheckInventory,
    useManagedInventory,
    type ManagedInventoryQuery,
} from '@/components/store/inventory/useManagedInventory';
import { InboxArtifactSourceBoundary } from '@/hooks/inbox/useInboxArtifactSource';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { countManagedInventoryToolsAttention } from '@/components/store/inventory/inventoryAttention';

type Props = Omit<Parameters<typeof ManagedInventorySections>[0], 'inventory' | 'input' | 'query'> & Readonly<{
    /** One Machine's own inventory (its Overview), or the Account's (Services → Checks · Watched, no Machine). */
    query: ManagedInventoryQuery;
    /** Publishes only acquired, complete inventory while its owning surface is presented. */
    onAttentionCountChange?: (count: number) => void;
}>;

function isConfiguredCheckOnlyQuery(query: ManagedInventoryQuery): boolean {
    return query.kinds !== undefined && query.kinds.length === 1 && query.kinds[0] === 'configuredCheck';
}

/** A managed inventory section for one door: the Overview's routed Machine, or the Account's (Services). No Settings administration preference is read or written. */
export function MachineManagedInventorySection(props: Props): React.ReactNode {
    if (props.onAttentionCountChange === undefined && isConfiguredCheckOnlyQuery(props.query)) {
        return <PluginSurfaceFocusEligibilityProvider active={props.query.presented}>
            <ConfiguredCheckInventoryBody {...props} />
        </PluginSurfaceFocusEligibilityProvider>;
    }
    return <PluginSurfaceFocusEligibilityProvider active={props.query.presented}>
        <InboxArtifactSourceBoundary><MachineInventoryBody {...props} /></InboxArtifactSourceBoundary>
    </PluginSurfaceFocusEligibilityProvider>;
}

function ConfiguredCheckInventoryBody(props: Props): React.ReactNode {
    const { query, onAttentionCountChange: _unused, ...sections } = props;
    const inventory = useManagedConfiguredCheckInventory(query);
    const input = React.useMemo(() => ({ scope: query.scope, machine: query.machine, projectKey: query.projectKey }),
        [query.scope, query.machine, query.projectKey]);
    return <ManagedInventorySections {...sections} inventory={inventory} input={input} />;
}

function MachineInventoryBody(props: Props): React.ReactNode {
    const { query, onAttentionCountChange, ...sections } = props;
    const inventory = useManagedInventory(query);
    const publishAttention = query.presented && inventory.coverage === 'complete' && !inventory.loading && onAttentionCountChange !== undefined;
    const attentionCount = React.useMemo(() => publishAttention ? countManagedInventoryToolsAttention(inventory.attention) : null,
        [inventory.attention, publishAttention]);
    React.useEffect(() => {
        if (attentionCount !== null) onAttentionCountChange?.(attentionCount);
    }, [attentionCount, onAttentionCountChange]);
    const input = React.useMemo(() => ({ scope: query.scope, machine: query.machine, projectKey: query.projectKey }),
        [query.scope, query.machine, query.projectKey]);
    return <ManagedInventorySections {...sections} inventory={inventory} input={input} />;
}
