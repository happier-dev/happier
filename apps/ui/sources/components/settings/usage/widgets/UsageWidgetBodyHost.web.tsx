import * as React from 'react';
import { View } from 'react-native';

import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import type { UsageWidgetBodyInput } from './UsageWidgetBody';
import { UsageWidgetQueryDemandHostContext, type UsageWidgetDemand } from './usageWidgetQueryDemandHost';
import { UsageWidgetFirstRead } from './usageWidgetFirstRead';
import { usageBodyOccurrence, useUsageBodyRememberedHeight } from './usageBodyHeightMemory';

type UsageWidgetBodyChunkProps = UsageWidgetBodyInput & Readonly<{ queryDemand?: UsageWidgetDemand }>;

// Start the existing lazy load with the measured frame and keep its failure/retry boundary.
const Content = retryableLazy<UsageWidgetBodyChunkProps & Readonly<{ showBody: boolean; room: React.ReactElement }>>(async () => {
    const { UsageWidgetBody: Body } = await import('./UsageWidgetBody');
    return { default: function UsageWidgetLoadedBody({ showBody, room, ...props }) {
        return showBody ? <Body {...props} /> : room;
    } };
});

export const UsageWidgetBody = React.memo((props: UsageWidgetBodyInput) => {
    const DemandHost = React.useContext(UsageWidgetQueryDemandHostContext);
    // The measured frame and the widget binder already supplied this demand.
    // Commit it before building the accounting body, even if its chunk is warm.
    if (DemandHost && props.id !== 'usage_sources' && !props.facts) {
        return <DemandHost id={props.id} input={props.input}>
            {(queryDemand, presentationReady) => <UsageWidgetBodyChunk {...props} queryDemand={queryDemand} presentationReady={presentationReady} />}
        </DemandHost>;
    }
    return <UsageWidgetBodyChunk {...props} />;
});

function UsageWidgetBodyChunk({ presentationReady = true, ...props }: UsageWidgetBodyChunkProps & Readonly<{ presentationReady?: boolean }>) {
    const presented = React.useRef(false);
    React.useLayoutEffect(() => {
        if (presentationReady) presented.current = true;
    }, [presentationReady]);
    const room = <UsageBodyLoadingRoom id={props.id} input={props.input} query={props.queryDemand?.registration?.query ?? null} serverId={props.serverId} testID={props.testID} />;
    // Subsequent Resource admissions retain the mounted body's existing continuity and controls.
    return <React.Suspense fallback={room}>
        <Content {...props} showBody={presentationReady || presented.current} room={room} />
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
