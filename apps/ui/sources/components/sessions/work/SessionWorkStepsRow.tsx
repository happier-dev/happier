import * as React from 'react';
import { View } from 'react-native';

import { SessionTaskListContent } from '@/components/sessions/workState/SessionTaskListContent';
import { PANE_TEXT_INSET_PX } from '@/components/ui/layout/headerBand';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionWorkStateSource, readSessionWorkStateSourceForDisplay } from '@/sync/domains/session/workState/readSessionWorkState';
import { selectSessionPlanItems } from '@/sync/domains/session/workState/selectSessionPlanItems';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

export const SessionWorkStepsRow = React.memo(function SessionWorkStepsRow({ sessionId, serverId }: Readonly<{
    sessionId: string;
    serverId: string | null;
}>) {
    const source = useSessionSelector(sessionId, serverId,
        session => session ? readSessionWorkStateSource(readSessionOwnerMetadataView(session)) : undefined);
    const plan = React.useMemo(() => {
        const snapshot = readSessionWorkStateSourceForDisplay(source);
        if (!snapshot) return null;
        const items = selectSessionPlanItems(snapshot);
        if (items.length === 0) return null;
        return { snapshot: { ...snapshot, items }, complete: items.filter(item => item.status === 'complete').length };
    }, [source]);
    const [expanded, setExpanded] = React.useState(false);
    if (!plan) return null;
    return (
        <ExpandableItem
            testID="session-work-steps-disclosure"
            expanded={expanded}
            onExpandedChange={setExpanded}
            header={({ headerProps }) => (
                <Item {...headerProps} testID="session-work-steps" title={t('sessionWork.steps')}
                    detail={t('session.transcript.planStepPosition', { step: plan.complete, total: plan.snapshot.items.length })}
                    density="compact" />
            )}
        >
            {expanded ? (
                <View style={{ paddingHorizontal: PANE_TEXT_INSET_PX, paddingBottom: 12, paddingTop: 4 }}>
                    <SessionTaskListContent snapshot={plan.snapshot} session={{ sessionId, serverId }} />
                </View>
            ) : null}
        </ExpandableItem>
    );
});
