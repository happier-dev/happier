import * as React from 'react';
import type { View } from 'react-native';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    newHostedDataViewAutomationDraft, readHostedDataViewScheduleEdit, renewHostedDataViewAutomation,
} from '@/sync/domains/workflows/hostedDataViewAutomation';
import { removeWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { publishWorkflowTriggerPostWriteFailure } from '../presentation/workflowPostWriteNotice';

import { accountTriggerRemoval } from './accountTriggerRows';
import { HostedDataViewScheduleFields, readHostedScheduleDelivery, type HostedScheduleDeliveryDraft } from './HostedDataViewScheduleFields';
import { readScheduleWhen } from './sessionTriggerForm';
import { TriggerPopover } from './TriggerPopover';

type SavedSchedule = Awaited<ReturnType<typeof readHostedDataViewScheduleEdit>>;
type EditorProps = Readonly<{
    set: WorkflowTriggerSetV1;
    artifactId: string;
    triggerId: WorkflowTriggerSetV1['triggers'][number]['id'];
    accountLifetime?: ServerAccountScopeLifetime | null;
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
    onHistory: () => void;
    pushedPage?: React.ComponentProps<typeof TriggerPopover>['pushedPage'];
    onToggleEnabled?: React.ComponentProps<typeof TriggerPopover>['onToggleEnabled'];
    onWritten: () => void;
}>;

export function HostedDataViewScheduleEditor(props: EditorProps) {
    const [lifetime] = React.useState(() => props.accountLifetime === undefined
        ? captureActiveServerAccountScopeLifetime() : props.accountLifetime);
    const { anchorRef, onRequestClose, onHistory, pushedPage, triggerId, artifactId } = props;
    const { automationId } = props.set;
    const [read, setRead] = React.useState<
        { kind: 'loading' } | { kind: 'unavailable'; error: unknown } | { kind: 'ready'; value: SavedSchedule }
    >({ kind: 'loading' });
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void readHostedDataViewScheduleEdit({ automationId, triggerId, artifactId }, {
            accountLifetime: lifetime, signal: controller.signal,
        }).then(value => {
            if (!controller.signal.aborted) setRead({ kind: 'ready', value });
        }, error => {
            if (!controller.signal.aborted) setRead({ kind: 'unavailable', error });
        });
        return () => { retirement.dispose(); controller.abort(); };
    }, [lifetime, automationId, triggerId, artifactId]);
    if (lifetime && read.kind === 'ready') {
        return <SavedHostedScheduleFields {...props} lifetime={lifetime} saved={read.value} />;
    }
    const loading = read.kind === 'loading' && lifetime !== null;
    return <TriggerPopover testID="workflows-column-trigger-popover"
        anchorRef={anchorRef} onRequestClose={onRequestClose} onHistory={onHistory}
        pushedPage={pushedPage} accountLifetime={lifetime} workflowOptions={[]}
        sessionId={null} initial={null} whenKinds={['schedule']} showThen={false}
        submitRefusal={read.kind === 'unavailable' ? formatWorkflowProblemMessage(read.error)
            : t(loading ? 'common.loading' : 'workflows.triggers.legacy.notAvailable')}
        newTitle={props.set.name ?? t('workflows.triggers.summary.schedule')}
        onSubmit={async () => false} />;
}

function SavedHostedScheduleFields({ lifetime, saved, ...props }: EditorProps & Readonly<{
    lifetime: ServerAccountScopeLifetime;
    saved: SavedSchedule;
}>) {
    const [delivery, setDelivery] = React.useState<HostedScheduleDeliveryDraft>(() => ({
        outcome: saved.delivery.kind, destination: saved.delivery.destination, credential: saved.delivery.credential,
        condition: saved.delivery.kind === 'alert' ? saved.delivery.condition : null,
    }));
    const attempt = React.useRef<Readonly<{
        draft: ReturnType<typeof newHostedDataViewAutomationDraft>;
        trigger: Extract<AutomationTriggerDefinitionInput, { kind: 'schedule' }>;
    }> | null>(null);
    const { anchorRef, onRequestClose, onHistory, pushedPage, onToggleEnabled, onWritten, artifactId, triggerId, set } = props;
    const { automationId } = set;
    const savedTrigger = saved.trigger;
    const selected = readHostedScheduleDelivery(delivery);
    return <TriggerPopover testID="workflows-column-trigger-popover"
        anchorRef={anchorRef} onRequestClose={onRequestClose} onHistory={onHistory} pushedPage={pushedPage}
        onToggleEnabled={onToggleEnabled}
        accountLifetime={lifetime} serverId={lifetime.scope.serverId} workflowOptions={[]} sessionId={null}
        initial={{ enabled: saved.enabled, when: { ...readScheduleWhen(savedTrigger.schedule), overlapPolicy: savedTrigger.overlapPolicy } }}
        savedNextRunAt={savedTrigger.nextRunAt} whenKinds={['schedule']} recurringOnly showThen={false}
        recurringScheduleTimezone={savedTrigger.schedule.kind === 'once' ? undefined : savedTrigger.schedule.timezone ?? undefined}
        lockWhileSubmitting hostComplete={selected !== undefined}
        submitRefusal={saved.enabled ? undefined : t('workflows.triggers.row.off')}
        newTitle={set.name ?? t('workflows.triggers.summary.schedule')}
        setRows={<HostedDataViewScheduleFields lifetime={lifetime} artifactId={artifactId} editing draft={delivery} onChange={setDelivery} />}
        onSubmit={async (_value, { trigger }) => {
            if (!lifetime.isCurrent() || !selected || trigger?.kind !== 'schedule' || trigger.schedule.kind === 'once') return false;
            const pending = attempt.current;
            const draft = pending && sameStrictJsonValue(trigger, pending.trigger, { omitUndefinedObjectMembers: true }) && sameStrictJsonValue(selected, pending.draft.delivery)
                ? pending.draft : newHostedDataViewAutomationDraft(artifactId, selected);
            attempt.current = { draft, trigger };
            const controller = new AbortController();
            const retirement = lifetime.onRetire(() => controller.abort());
            try {
                const done = await renewHostedDataViewAutomation({ automationId, triggerId, artifactId }, draft,
                    { accountLifetime: lifetime, signal: controller.signal }, false,
                    { expectedRevision: saved.revision, schedule: trigger.schedule, overlapPolicy: trigger.overlapPolicy });
                if (!done) return false;
                if (lifetime.isCurrent()) onWritten();
            } finally {
                retirement.dispose();
            }
        }}
        onDelete={async () => {
            const receipt = await removeWorkflowTrigger(accountTriggerRemoval(set, triggerId), { accountLifetime: lifetime });
            if (lifetime.isCurrent()) {
                onWritten();
                publishWorkflowTriggerPostWriteFailure(receipt);
            }
        }} />;
}
