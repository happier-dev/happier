import * as React from 'react';
import { DATABASE_FINDING_EVENT_REF } from '@happier-dev/database-protocol';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AutomationRunPluginEventTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';

import { readMachineServicesEventRoleId } from '@happier-dev/plugins-machine-services/health-results';
import { isGithubChecksEventV1 } from '@happier-dev/protocol/automations/event-setup-result';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MachineWatchOffNotice } from '@/components/machines/security/MachineWatchOffNotice';
import { buildServiceCheckHref } from '@/components/projects/deployments/deploymentNavigation';
import { PluginEventAutomationEditor, type PluginEventEditorPresentation } from '@/components/automations/editor/PluginEventAutomationEditor';
import { formatAutomationSourceRemoval, formatAutomationSourceSetupWarning } from '@/components/automations/list/automationListFormatting';
import { Item } from '@/components/ui/lists/Item';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import type { WorkflowRetainedEventDraftRef } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import type { TriggerWhenValue } from './sessionTriggerForm';
import { TriggerCheckNowRow } from './TriggerCheckNowRow';
import { TriggerEventDiagnostic } from './TriggerEventDiagnostic';

const styles = StyleSheet.create({
    inFlowFoot: { alignItems: 'flex-start' },
});

type EventWhen = Extract<TriggerWhenValue, { kind: 'pluginEvent' }>;

/**
 * An Event's setup is its own step wherever a trigger's rows stand, as on the Link sheet: it replaces the trigger's
 * rows, with one footer, and comes back on Done or Cancel. A popover that hosts the rows (the sentence's detail chip)
 * provides the step; without one, the trigger card holds it in flow.
 */
export type TriggerEventStep = Readonly<{
    editing: boolean;
    onEditingChange: (editing: boolean) => void;
    maxHeight?: number;
}>;

export const TriggerEventStepContext = React.createContext<TriggerEventStep | null>(null);

export function TriggerPluginEventRows(props: Readonly<{
    testID: string;
    when: EventWhen;
    onChange: (next: TriggerWhenValue) => void;
    machineId: string | null;
    serverId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    eventTitle?: string;
    eventEdit?: Readonly<{ automationId: string; triggerId: string }>;
    activityEvent?: AutomationRunPluginEventTriggerEvidenceV1;
    retainedEvent?: WorkflowRetainedEventDraftRef;
    readPreviewDefinition?: Extract<React.ComponentProps<typeof TriggerEventDiagnostic>, { kind: 'retained' }>['readPreviewDefinition'];
    editing?: boolean;
    onEditingChange?: (editing: boolean) => void;
    editorMaxHeight?: number;
    editorPresentation?: PluginEventEditorPresentation;
    folderSetup?: boolean;
    allowsObservationOnly?: boolean;
    initialEventSeed?: PluginEventAutomationSetupSeed;
    initialEventEditSeed?: PluginEventAutomationEditSeed;
    onEditSeedApplied?: React.ComponentProps<typeof PluginEventAutomationEditor>['onEditSeedApplied'];
    /**
     * The resting entry that opens the Event editor, drawn by a host that lays rows on its own label track
     * (the "When it runs" card); the editor, its seed read and its test stay here.
     */
    /** `configured`: the trigger has a saved source (its sealed setup is read only when opened), so it isn't "Set up". */
    renderEntry?: (entry: Readonly<{ detail: string | undefined; configured: boolean; onPress: () => void }>) => React.ReactNode;
}>) {
    const router = useRouter();
    const activeLifetime = useActiveServerAccountScopeLifetime(props.accountLifetime === undefined);
    const account = usePluginSurfaceAccountEncryptionMode({ accountLifetime: props.accountLifetime ?? activeLifetime });
    const [inlineEditing, setInlineEditing] = React.useState(false);
    const editing = props.editing ?? inlineEditing;
    const setEditing = (next: boolean) => {
        setInlineEditing(next);
        props.onEditingChange?.(next);
    };
    const [seedRead, setSeedRead] = React.useState<Readonly<{ status: 'loading' | 'unavailable' | 'ready'; seed: PluginEventAutomationEditSeed | null;
        automationId?: string; triggerId?: string; lifetime?: ServerAccountScopeLifetime }>>({ status: 'loading', seed: null });
    const [retry, setRetry] = React.useState(0);
    const automationId = props.eventEdit?.automationId;
    const triggerId = props.eventEdit?.triggerId;
    const needsSeed = editing && props.when.value === null
        && (props.initialEventEditSeed !== undefined || (automationId !== undefined && triggerId !== undefined));
    React.useEffect(() => {
        if (!needsSeed || props.initialEventEditSeed || !automationId || !triggerId) return;
        const lifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
        if (!lifetime?.isCurrent()) return;
        let alive = true;
        setSeedRead({ status: 'loading', seed: null, automationId, triggerId });
        void sync.getAutomationPluginEventEditSeed(automationId, triggerId, { accountLifetime: lifetime }).then((seed) => {
            if (alive && lifetime.isCurrent()) setSeedRead({ status: seed ? 'ready' : 'unavailable', seed, automationId, triggerId, lifetime });
        }).catch(() => {
            if (alive && lifetime.isCurrent()) setSeedRead({ status: 'unavailable', seed: null, automationId, triggerId, lifetime });
        });
        return () => { alive = false; };
    }, [automationId, triggerId, needsSeed, props.accountLifetime, props.initialEventEditSeed, retry]);
    const configured = props.when.value !== null || props.eventEdit !== undefined;
    const matchingSeedRead = seedRead.automationId === automationId && seedRead.triggerId === triggerId
        && (props.accountLifetime === undefined || seedRead.lifetime === props.accountLifetime)
        && seedRead.lifetime?.isCurrent() === true ? seedRead : null;
    const removal = formatAutomationSourceRemoval(props.when.sourceStatus);
    const sourceLabel = formatAutomationSourceSetupWarning(props.when.sourceSetupRequired)
        ?? removal?.label ?? props.when.value?.displayLabel
        ?? (props.initialEventEditSeed ?? matchingSeedRead?.seed)?.source.displayLabel;
    const eventRef = props.when.value?.eventRef ?? props.when.eventRef;
    const source = props.when.value;
    const watcherMachineId = source === null ? props.when.watcherMachineId ?? null
        : source.observationTransport.kind === 'durablePush' ? null : source.observationTransport.watcherMaterializationRef.machineId;
    // The check a Home runs has its own page, with its own Edit; the Event editor only knows sources a machine watches.
    const homeCheck = props.eventEdit && eventRef && arePluginContributionIdentitiesEqual(eventRef, HOME_MONITOR_EVENT_REFS_V1.monitor)
        ? props.eventEdit : null;
    const open = () => homeCheck ? router.push(buildServiceCheckHref({ ...homeCheck,
        serverId: props.accountLifetime?.scope.serverId ?? props.serverId ?? undefined }) as never) : setEditing(true);
    const retained = props.retainedEvent;
    const matchesRetained = source && retained && source.sourceInstanceId === retained.sourceInstanceId
        && source.sourceContractVersion === retained.sourceContractVersion
        && arePluginContributionIdentitiesEqual(source.eventRef, retained.eventRef);
    const readStatus = props.initialEventEditSeed ? 'ready'
        : matchingSeedRead?.status ?? 'loading';
    const renderSeedRead = () => {
        const read = <Item testID={`${props.testID}-event-read`}
            title={t(readStatus === 'loading' ? 'common.loading' : 'automations.form.trigger.sourceUnavailable')}
            onPress={readStatus === 'unavailable' ? () => setRetry((value) => value + 1) : undefined}
            detail={readStatus === 'unavailable' ? t('common.retry') : undefined} showChevron={false} />;
        const cancel = <RoundButton testID="automation-plugin-event-cancel" size="small" display="inverted"
            title={t('common.cancel')} onPress={() => setEditing(false)} />;
        return props.editorPresentation === 'inFlow' ? <>{read}<View style={styles.inFlowFoot}>{cancel}</View></>
            : <FloatingOverlay maxHeight={props.editorMaxHeight} surfaceChrome="theme" footer={cancel}>{read}</FloatingOverlay>;
    };
    return <>
        {editing ? needsSeed && readStatus !== 'ready' ? renderSeedRead() : <PluginEventAutomationEditor
                automationId={automationId ?? 'trigger-draft'} clientId={triggerId ?? 'event-draft'}
                value={props.when.value} seed={needsSeed ? props.initialEventEditSeed ?? matchingSeedRead?.seed ?? null : null} initialEventRef={eventRef ?? null}
                authoringMachineId={props.initialEventSeed?.monitoringMachineId ?? props.machineId} serverId={props.serverId}
                initialSetupSeed={props.initialEventSeed}
                onEditSeedApplied={props.onEditSeedApplied}
                observationOnly={props.when.observationOnly}
                allowsObservationOnly={props.allowsObservationOnly}
                maxHeight={props.editorMaxHeight}
                presentation={props.editorPresentation}
                folderSetup={props.folderSetup}
                onComplete={(value, intent) => { props.onChange({ kind: 'pluginEvent', value, ...intent }); setEditing(false); }}
                onCancel={() => setEditing(false)} /> : props.renderEntry ? props.renderEntry({
                    detail: sourceLabel ?? (configured ? t('automations.form.trigger.sourceConfigured') : undefined), configured,
                    onPress: open }) : <Item testID={`${props.testID}-configure-event`}
                title={t(props.when.value || props.eventEdit || props.initialEventEditSeed ? 'workflows.triggers.popover.editEvent' : 'workflows.triggers.popover.configureEvent')}
                subtitle={props.eventTitle}
                detail={sourceLabel} onPress={open} />}
        {!editing && eventRef && readMachineServicesEventRoleId(eventRef) !== null ? <MachineWatchOffNotice testID={`${props.testID}-role-off`}
            serverId={props.accountLifetime?.scope.serverId ?? props.serverId} machineId={watcherMachineId} watches="events" /> : null}
        {!editing && configured && account.status === 'ready' && account.mode === 'e2ee'
            && eventRef && arePluginContributionIdentitiesEqual(eventRef, DATABASE_FINDING_EVENT_REF)
            ? <SurfaceStateCard kind="empty" size="line" title={t('workflows.problem.databaseFindingRestartForTrigger')} /> : null}
        {/* The saved source is what gets checked, so an edited one offers this again once it is saved. */}
        {!editing && props.eventEdit && props.when.value === null && eventRef && isGithubChecksEventV1(eventRef)
            ? <TriggerCheckNowRow key={`${props.eventEdit.automationId}:${props.eventEdit.triggerId}`} testID={`${props.testID}-check-now`}
                automationId={props.eventEdit.automationId} triggerId={props.eventEdit.triggerId} accountLifetime={props.accountLifetime} /> : null}
        {matchesRetained ? <TriggerEventDiagnostic testID={`${props.testID}-test`} kind="retained"
            retainedEvent={retained} trigger={source} serverId={props.serverId} accountLifetime={props.accountLifetime}
            readPreviewDefinition={props.readPreviewDefinition} disabled={editing} />
            : props.activityEvent ? <TriggerEventDiagnostic testID={`${props.testID}-test`} kind="evidence"
            evidence={props.activityEvent} trigger={props.when.value} serverId={props.serverId} accountLifetime={props.accountLifetime} disabled={editing} /> : null}
    </>;
}
