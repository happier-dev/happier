import * as React from 'react';
import { View } from 'react-native';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { SessionAutomationDraftPopover } from '@/components/sessions/new/components/NewSessionTriggersActionChip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { formatTriggerSetSummary } from './formatTriggerSummary';

const EMPTY_AUTOMATIONS: SessionInitialTriggerV1[] = [];

export function ReusableAutomationsSection(props: Readonly<{
    testID: string;
    automations?: SessionInitialTriggerV1[];
    onChange: (automations: SessionInitialTriggerV1[]) => void | false | Promise<void | false>;
    machineId?: string | null;
    serverId?: string | null;
}>) {
    const anchorRef = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const entries = props.automations ?? EMPTY_AUTOMATIONS;

    return <ItemGroup title={t('workflows.triggers.section.title')}>
        <View ref={anchorRef} collapsable={false}>
            <Item testID={`${props.testID}.open`}
                title={entries.length === 0
                    ? t('workflows.triggers.composerSentence.add')
                    : formatTriggerSetSummary(entries.map(({ trigger }) => trigger))}
                onPress={() => setOpen(true)} />
        </View>
        {open ? <SessionAutomationDraftPopover allowWorkflowTarget
            anchorRef={anchorRef}
            initialTriggers={entries}
            machineId={props.machineId ?? null}
            serverId={props.serverId ?? null}
            onInitialTriggersChange={(update) => props.onChange(update(entries))}
            onRequestClose={() => setOpen(false)} /> : null}
    </ItemGroup>;
}
