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
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { Item } from '@/components/ui/lists/Item';
import { refreshPausedTriggerPermission } from '@/components/settings/account/standingPermissions/pausedPermissions';
import { t } from '@/text';
import { isWorkflowLibraryTriggerSetOff } from '../library/workflowLibraryCollection';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { publishBrokerPermissionWithdrawalNotice, publishWorkflowTriggerPostWriteFailure } from '../presentation/workflowPostWriteNotice';

import { accountTriggerRemoval, readRecurringDataViewDelivery } from './accountTriggerRows';
import {
    HostedDataViewScheduleFields, HostedScheduleResultRow, initialHostedScheduleDelivery, readHostedScheduleDelivery, type HostedScheduleDeliveryDraft,
} from './HostedDataViewScheduleFields';
import { formatTriggerSetSummary } from './formatTriggerSummary';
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
    /** Why it doesn't start at the moment, with the way to go on. */
    pause?: React.ReactNode;
    keyPaused?: boolean;
}>;

/** The When a saved schedule was written with; its listed and its reviewed copy read the same way. */
function readSavedWhen(trigger: Pick<SavedSchedule['trigger'], 'schedule' | 'overlapPolicy'>) {
    return { ...readScheduleWhen(trigger.schedule), overlapPolicy: trigger.overlapPolicy };
}

export function HostedDataViewScheduleEditor(props: EditorProps) {
    const [lifetime] = React.useState(() => props.accountLifetime === undefined
        ? captureActiveServerAccountScopeLifetime() : props.accountLifetime);
    const { anchorRef, onRequestClose, onHistory, onWritten, pushedPage, onToggleEnabled, triggerId, artifactId, set } = props;
    const { automationId } = set;
    const listed = readRecurringDataViewDelivery(set);
    const [read, setRead] = React.useState<
        { kind: 'loading' } | { kind: 'unavailable'; error: unknown } | { kind: 'ready'; value: SavedSchedule }
    >({ kind: 'loading' });
    const [edited, setEdited] = React.useState<HostedScheduleDeliveryDraft | null>(null);
    const attempt = React.useRef<Readonly<{
        draft: ReturnType<typeof newHostedDataViewAutomationDraft>;
        trigger: Extract<AutomationTriggerDefinitionInput, { kind: 'schedule' }>;
    }> | null>(null);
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
    }, [lifetime, automationId, triggerId, artifactId, set.revision, set.enabled, listed?.enabled]);
    const saved = read.kind === 'ready' ? read.value : null;
    const needsRearm = saved?.kind === 'rearm_required';
    const savedDelivery = saved?.delivery;
    // The list already knows this schedule's cadence: it opens the form at once, and only what is sent is read.
    const savedTrigger = saved?.trigger ?? listed;
    if (!savedTrigger) return null;
    const when = readSavedWhen(savedTrigger);
    const delivery: HostedScheduleDeliveryDraft | null = edited ?? (savedDelivery ? {
        outcome: savedDelivery.kind, destination: savedDelivery.destination ?? null, credential: savedDelivery.credential ?? null,
        condition: savedDelivery.kind === 'alert' ? savedDelivery.condition : null,
    } : needsRearm ? initialHostedScheduleDelivery : null);
    const selected = delivery ? readHostedScheduleDelivery(delivery) : undefined;
    const enabled = saved?.enabled ?? !isWorkflowLibraryTriggerSetOff(set);
    const canEdit = enabled || needsRearm || props.keyPaused === true;
    const refusal = read.kind === 'unavailable' || lifetime === null
        ? formatWorkflowProblemMessage(read.kind === 'unavailable' ? read.error : null, 'schedule') : undefined;
    const known = savedDelivery ?? readListedHostedDataViewDelivery(set.observationOnly?.brokerDeliveryReview);
    return <TriggerPopover testID="workflows-column-trigger-popover"
        // One form from the first frame. Only a cadence saved since that list was read starts it again.
        key={saved && listed && !sameStrictJsonValue(when, readSavedWhen(listed), { omitUndefinedObjectMembers: true }) ? 'reviewed' : 'listed'}
        anchorRef={anchorRef} onRequestClose={onRequestClose} onHistory={onHistory} pushedPage={pushedPage}
        onToggleEnabled={needsRearm ? undefined : onToggleEnabled}
        accountLifetime={lifetime} serverId={lifetime?.scope.serverId} workflowOptions={[]} sessionId={null}
        initial={{ enabled, when }}
        savedNextRunAt={refusal === undefined && !props.keyPaused ? savedTrigger.nextRunAt : null} whenKinds={['schedule']} recurringOnly showThen={false}
        recurringScheduleTimezone={savedTrigger.schedule.kind === 'once' ? undefined : savedTrigger.schedule.timezone ?? undefined}
        lockWhileSubmitting hostComplete={selected !== undefined} problemScope="schedule"
        submitRefusal={refusal}
        readOnly={canEdit || refusal !== undefined ? undefined : { notice: t('workflows.triggers.hosted.turnOnToChange'), canTurnOn: true }}
        submitLabel={needsRearm ? t('viewChecks.approveSave') : undefined}
        newTitle={formatTriggerSetSummary([savedTrigger], { offSaidElsewhere: true })}
        setRows={canEdit && lifetime && delivery
            ? <>
                {props.pause}
                {needsRearm ? <Item mode="info" title={t('workflows.bi.hostedResultNeedsRearm')} showChevron={false} /> : null}
                <HostedDataViewScheduleFields lifetime={lifetime} artifactId={artifactId}
                    editing={needsRearm ? undefined : true} draft={delivery} onChange={setEdited} />
            </>
            : <>
                {props.pause}
                {known ? <HostedScheduleResultRow outcome={known.kind} /> : null}
                {known && !enabled ? <Item mode="info" title={t('workflows.bi.scheduledDestination')}
                    subtitle={known.destination?.endpoint.label ?? known.destination?.endpoint.id} subtitleLines={0} showChevron={false} />
                    : <Item mode="info" title={t('common.loading')} showChevron={false} />}
            </>}
        onSubmit={async (_value, { trigger }) => {
            if (!saved || !lifetime?.isCurrent() || !selected || trigger?.kind !== 'schedule' || trigger.schedule.kind === 'once') return false;
            const pending = attempt.current;
            const draft = pending && sameStrictJsonValue(trigger, pending.trigger, { omitUndefinedObjectMembers: true }) && sameStrictJsonValue(selected, pending.draft.delivery)
                ? pending.draft : newHostedDataViewAutomationDraft(artifactId, selected);
            attempt.current = { draft, trigger };
            const controller = new AbortController();
            const retirement = lifetime.onRetire(() => controller.abort());
            try {
                const receipt = await renewHostedDataViewAutomation({ automationId, triggerId, artifactId }, draft,
                    { accountLifetime: lifetime, signal: controller.signal }, !saved.enabled && (needsRearm || props.keyPaused === true),
                    { expectedRevision: saved.revision, schedule: trigger.schedule, overlapPolicy: trigger.overlapPolicy,
                        name: saved.kind === 'rearm_required' ? saved.name ?? set.name ?? undefined : undefined });
                if (!receipt) return false;
                if (lifetime.isCurrent()) {
                    if (props.keyPaused) refreshPausedTriggerPermission(lifetime, triggerId);
                    onWritten();
                    if (receipt !== true) publishBrokerPermissionWithdrawalNotice(receipt);
                }
            } finally {
                retirement.dispose();
            }
        }}
        onDelete={lifetime === null ? undefined : async () => {
            const receipt = await removeWorkflowTrigger(accountTriggerRemoval(set, triggerId), { accountLifetime: lifetime });
            if (lifetime.isCurrent()) {
                onWritten();
                publishWorkflowTriggerPostWriteFailure(receipt);
            }
        }} />;
}
