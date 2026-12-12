import * as React from 'react';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { describeAgentRetention, describeAgentSessionFootprint, describeNeverRetention, formatLocalHistoryDays, type LocalHistorySourceStatus } from './localHistoryPresentation';

export const AgentRetentionRow = React.memo(function AgentRetentionRow({ row, onSetNever }: Readonly<{
    row: LocalHistorySourceStatus;
    onSetNever: (source: LocalHistorySourceStatus['source']) => Promise<void>;
}>) {
    const [saving, setSaving] = React.useState(false);
    const id = `local-history-retention-${row.source.agentId}-${row.source.sourceKey}`;
    const subtitle = [describeAgentSessionFootprint(row), describeAgentRetention(row)].filter(Boolean).join(' · ');
    const retention = row.retention;
    const accessory = retention?.writable && !retention.never && retention.neverDays !== null ? (
        <PolicyValueSelect testID={`${id}-period`} label={t('machineStorage.localHistory.retentionLabel')}
            value={formatLocalHistoryDays(retention.currentDays ?? retention.defaultDays)} selectedId={null} disabled={saving}
            choices={[{ id: 'never', title: t('machineStorage.localHistory.never'), subtitle: describeNeverRetention(row.label, retention.neverDays) }]}
            onSelect={() => {
                setSaving(true);
                fireAndForget(onSetNever(row.source).finally(() => setSaving(false)), { tag: 'AgentRetentionRow.setNever' });
            }} />
    ) : null;
    return <Item testID={id} title={row.label} subtitle={subtitle} subtitleLines={3} mode="info"
        icon={<Icon name="chat" size={18} />} rightElement={accessory} />;
});
