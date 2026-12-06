import * as React from 'react';
import { View } from 'react-native';

import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import type { UsageWidgetBodyInput } from './UsageWidgetBody';
import { UsageWidgetQueryDemandHostContext } from './usageWidgetQueryDemandHost';
import { UsageWidgetFirstRead } from './usageWidgetFirstRead';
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
    return <React.Suspense fallback={<UsageBodyLoadingRoom id={props.id} input={props.input} query={props.queryDemand?.registration?.query ?? null} serverId={props.serverId} testID={props.testID} />}>
        <Content {...props} />
    </React.Suspense>;
}

/**
 * While the body's code loads, hold the room the body last drew here so its arrival moves nothing below it. The room
 * is the body's own first-read shape (UsageWidgetFirstRead), never a centred spinner card or a list room every card
 * shares and then leaves (USAGE-DESIGN-PASS-57 #6, 82F fresh-profile reflow).
 */
function UsageBodyLoadingRoom(props: Pick<React.ComponentProps<typeof Content>, 'id' | 'input' | 'serverId' | 'testID'> & Readonly<{ query: UsageQuery | null }>) {
    const remembered = useUsageBodyRememberedHeight(usageBodyOccurrence(props.serverId, props.testID));
    const placeholder = <UsageWidgetFirstRead id={props.id} input={props.input} query={props.query} testID={`${props.testID}.loading`} />;
    if (remembered === null) return placeholder;
    return <View style={{ height: remembered, overflow: 'hidden' }}>{placeholder}</View>;
}
