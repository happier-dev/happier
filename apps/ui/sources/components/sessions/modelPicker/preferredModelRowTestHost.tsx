import * as React from 'react';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/schemas';

import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { useExactModelChoice } from './useExactModelChoice';

/** Test host: one saved model preference as a settings row, the way Agent settings and Team defaults draw it. */
export function PreferredModelRowTestHost(props: Readonly<{
    agentTargetKey: string;
    agentId?: string | null;
    machineId: string | null;
    serverId: string | null;
    selection?: SessionModelSelection | null;
    onChange: (selection: SessionModelSelection | undefined) => void;
}>) {
    const title = t('profiles.preferredModel.title');
    const choice = useExactModelChoice({
        purpose: 'preference', agentTargetKey: props.agentTargetKey, agentId: props.agentId ?? null, machineId: props.machineId,
        serverId: props.serverId, selected: props.selection?.v === 1 ? props.selection.ref : null, title,
        fallbackLabel: t('profiles.preferredModel.none'),
    });
    return <Item title={title} subtitle={choice.presentation.subtitle} detail={choice.presentation.detail}
        accessibilityLabel={choice.presentation.accessibilityLabel}
        onPress={() => choice.open(ref => props.onChange(ref ? { v: 1, updatedAt: Date.now(), ref } : undefined))} />;
}
