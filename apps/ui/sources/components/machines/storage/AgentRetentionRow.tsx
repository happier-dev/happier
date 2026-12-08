import * as React from 'react';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';

import { describeAgentRetention, describeAgentSessionFootprint, type LocalHistorySourceStatus } from './localHistoryPresentation';

export const AgentRetentionRow = React.memo(function AgentRetentionRow({ row }: Readonly<{ row: LocalHistorySourceStatus }>) {
    const subtitle = [describeAgentSessionFootprint(row), describeAgentRetention(row)].filter(Boolean).join(' · ');
    return <Item testID={`local-history-retention-${row.source.agentId}-${row.source.sourceKey}`}
        title={row.label} subtitle={subtitle} subtitleLines={3} mode="info" icon={<Icon name="chat" size={18} />} />;
});
