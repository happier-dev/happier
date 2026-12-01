import * as React from 'react';
import { View } from 'react-native';

import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { t } from '@/text';

import type { UsageWidgetBodyInput } from './UsageWidgetBody';
import { UsageWidgetQueryDemandHostContext } from './usageWidgetQueryDemandHost';
import { UsageCostFactsReading } from './UsageCostFactsReading';
import { usageBodyOccurrence, useUsageBodyRememberedHeight } from './usageBodyHeightMemory';

// Keep the widget catalog lightweight until an actual Usage occurrence mounts.
const Content = retryableLazy(async () => ({
    default: (await import('./UsageWidgetBody')).UsageWidgetBody,
}));

export const UsageWidgetBody = React.memo((props: UsageWidgetBodyInput) => {
    const DemandHost = React.useContext(UsageWidgetQueryDemandHostContext);
    // The frame has been measured and the binder has resolved the widget. Commit
    // its query outside Suspense so the lazy visual chunk cannot hold the batch.
    if (DemandHost && props.id !== 'usage_sources' && !props.facts) {
        return <DemandHost id={props.id} input={props.input}>
            {queryDemand => <UsageWidgetBodyChunk {...props} queryDemand={queryDemand} />}
        </DemandHost>;
    }
    return <UsageWidgetBodyChunk {...props} />;
});

function UsageWidgetBodyChunk(props: React.ComponentProps<typeof Content>) {
    return <React.Suspense fallback={<UsageBodyLoadingRoom id={props.id} serverId={props.serverId} testID={props.testID} />}>
        <Content {...props} />
    </React.Suspense>;
}

/**
 * While the body's code loads, hold the room the body last drew here so its arrival moves nothing below it. The room
 * holds the same loading rows the body's own first read draws, never a centred spinner card of a fixed height that
 * every card shares and then leaves (USAGE-DESIGN-PASS-57 #6).
 */
function UsageBodyLoadingRoom(props: Pick<React.ComponentProps<typeof Content>, 'id' | 'serverId' | 'testID'>) {
    const remembered = useUsageBodyRememberedHeight(usageBodyOccurrence(props.serverId, props.testID));
    const testID = `${props.testID}.loading`;
    const placeholder = props.id === 'usage_cost_facts' ? <UsageCostFactsReading testID={testID} /> : (
        <ItemLoadStateRows testID={testID} state={LOADING} rows={3} lines={2} shape="list"
            accessibilityLabel={t('usage.board.page.loading')} />
    );
    if (remembered === null) return placeholder;
    return <View style={{ height: remembered, overflow: 'hidden' }}>{placeholder}</View>;
}

const LOADING = Object.freeze({ kind: 'loading' as const });
