import * as React from 'react';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { SessionAutomationDraftPopover } from '@/components/sessions/new/components/NewSessionTriggersActionChip';
import { usePreferredAuthoringPlacement } from '@/components/sessions/authoring/controls/usePreferredAuthoringPlacement';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useWorkflowReferenceTitleRead } from '../presentation/workflowReferenceOptions';
import { formatTriggerSetSummary } from './formatTriggerSummary';
import { describeTriggerTarget } from './sessionTriggerGroups';

/** Mounted only while open: a host without its own Machine sets up on the person's preferred one, as the Agent list does. */
function PlacedAutomationDraftPopover(props: Omit<React.ComponentProps<typeof SessionAutomationDraftPopover>, 'machineId'>
    & Readonly<{ hostMachineId: string | null | undefined }>) {
    const { hostMachineId, ...popover } = props;
    const { machineId } = usePreferredAuthoringPlacement({ scope: useActiveServerAccountScope(), machineId: hostMachineId });
    return <SessionAutomationDraftPopover {...popover} machineId={machineId} />;
}

const EMPTY_AUTOMATIONS: SessionInitialTriggerV1[] = [];

export function ReusableAutomationsSection(props: Readonly<{
    testID: string;
    /** When these automations run, for the thing that carries them. */
    description?: string;
    automations?: SessionInitialTriggerV1[];
    onChange: (automations: SessionInitialTriggerV1[]) => void | false | Promise<void | false>;
    machineId?: string | null;
    serverId?: string | null;
}>) {
    const anchorRef = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const entries = props.automations ?? EMPTY_AUTOMATIONS;
    const workflowReferences = React.useMemo(() => entries.flatMap(({ target }) => target.kind === 'workflow' ? [target.ref] : []), [entries]);
    const { title: resolveWorkflowTitle } = useWorkflowReferenceTitleRead(workflowReferences);

    return <ItemGroup title={t('workflows.triggers.section.title')} description={props.description}>
        <View ref={anchorRef} collapsable={false}>
            {entries.length === 0 ? null : <Item testID={`${props.testID}.open`}
                title={formatTriggerSetSummary(entries.map(({ trigger }) => trigger))}
                subtitle={joinHappierFacts(...new Set(entries.map(({ target }) => describeTriggerTarget(target, resolveWorkflowTitle))))}
                onPress={() => setOpen(true)} />}
            <ItemAddRow testID={entries.length === 0 ? `${props.testID}.open` : `${props.testID}.add`}
                title={t('workflows.triggers.composerSentence.addRow')} onPress={() => setOpen(true)} />
        </View>
        {open ? <PlacedAutomationDraftPopover allowWorkflowTarget
            anchorRef={anchorRef}
            initialTriggers={entries}
            hostMachineId={props.machineId}
            serverId={props.serverId ?? null}
            onInitialTriggersChange={(update) => props.onChange(update(entries))}
            onRequestClose={() => setOpen(false)} /> : null}
    </ItemGroup>;
}
