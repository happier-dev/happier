import * as React from 'react';
import { Pressable, View } from 'react-native';
import { SessionInitialTriggerV1Schema, type SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { getNewSessionTriggersActionChipPlacement, NEW_SESSION_TRIGGERS_CHIP_KEY as CHIP_KEY } from '../newSessionActionChipPlacements';
export { getNewSessionTriggersActionChipPlacement } from '../newSessionActionChipPlacements';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MenuGroupSeparator } from '@/components/ui/lists/MenuGroupSeparator';
import { Item } from '@/components/ui/lists/Item';
import { AgentInputSelectionPopover } from '@/components/sessions/agentInput/selection/AgentInputSelectionPopover';
import { AgentInputPopoverSurface } from '@/components/sessions/agentInput/components/AgentInputPopoverSurface';
import { TriggerPopover } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRow } from '@/components/workflows/triggers/TriggerRow';
import { describeTriggerTarget } from '@/components/workflows/triggers/sessionTriggerGroups';
import { formatTriggerSetSummary, formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { SESSION_TRIGGER_WHEN_KINDS, readTriggerThen, readTriggerWhen, type TriggerWhenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { useTriggerThenOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { useWorkflowReferenceTitleRead } from '@/components/workflows/presentation/workflowReferenceOptions';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { NewSessionAutomationControls } from '../hooks/screenModel/useNewSessionAutomationCreation';
import { NewSessionAutomationSentence } from './NewSessionAutomationSentence';

/** The lab's Automations form width (`fAuto`). */
const AUTOMATION_SENTENCE_WIDTH = 432;
const EMPTY_SCHEDULED: NonNullable<NewSessionAutomationControls['triggers']> = [];

type InitialTriggersProps = Readonly<{
    initialTriggers: SessionInitialTriggerV1[];
    newSessionAutomation?: NewSessionAutomationControls;
    onInitialTriggersChange: (update: (current: SessionInitialTriggerV1[]) => SessionInitialTriggerV1[]) => void | false | Promise<void | false>;
    machineId: string | null;
    serverId: string | null;
    /** Set ones stay listed, so the person can remove them for this computer. */
    thisSessionUnavailable?: boolean;
    initialTriggerRunsOn?: ServerAccountScopeLifetime | null;
}>;

/** Draft-only consumer. Session birth is the sole trigger writer. */
export function createNewSessionTriggersActionChip(props: InitialTriggersProps): AgentInputExtraActionChip {
    const triggers = [...props.initialTriggers.map((entry) => entry.trigger),
        ...(props.newSessionAutomation?.triggers.map((entry) => entry.definition) ?? [])];
    const label = triggers.length === 0 ? t('workflows.triggers.section.title') : formatTriggerSetSummary(triggers);
    return {
        key: CHIP_KEY,
        controlId: 'automation',
        placement: getNewSessionTriggersActionChipPlacement({ chosen: triggers.length > 0 }),
        stabilityKey: JSON.stringify([triggers, props.machineId, props.serverId, props.newSessionAutomation?.availability,
            Boolean(props.newSessionAutomation?.replaceTriggers), props.newSessionAutomation?.presetPlacement,
            props.thisSessionUnavailable, props.initialTriggerRunsOn?.scope ?? props.initialTriggerRunsOn]),
        collapsedAction: ({ openCollapsedPopover, tint }) => ({
            id: CHIP_KEY, label,
            icon: <Icon name="lightning" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={tint} />,
            opensPicker: true,
            onPress: () => openCollapsedPopover(CHIP_KEY),
        }),
        renderCollapsedPopover: ({ anchorRef, onRequestClose }) => (
            <SessionAutomationDraftPopover {...props} anchorRef={anchorRef} onRequestClose={onRequestClose} />
        ),
        render: ({ chipStyle, chipAnchorRef, iconColor, showLabel, textStyle, toggleCollapsedPopover }) => (
            <Pressable ref={chipAnchorRef} testID="new-session-triggers-chip"
                accessibilityRole="button" accessibilityLabel={label}
                onPress={() => toggleCollapsedPopover?.(CHIP_KEY)} style={({ pressed }) => chipStyle(pressed)}>
                <Icon name="lightning" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />
                {showLabel ? <Text numberOfLines={1} style={textStyle}>{label}</Text> : null}
            </Pressable>
        ),
    };
}

/** Option catalog reads are mounted only when the visible trigger editor opens. */
export function SessionAutomationDraftPopover(props: InitialTriggersProps & Readonly<{
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
    allowWorkflowTarget?: boolean;
    /**
     * Opens straight on one automation (its index) or on the new-automation sentence, for a host that
     * lists the automations itself (a Role or Preset editor). Leaving that step closes the popover.
     */
    initialEditing?: number | 'new';
}>): React.ReactElement {
    const scheduled = props.newSessionAutomation?.triggers ?? EMPTY_SCHEDULED;
    // With nothing set, the chip opens straight on the sentence (lab `fAuto`); with something set, on its list.
    const [editing, setEditing] = React.useState<number | 'new' | Readonly<{ workflowWhen: TriggerWhenValue }> | null>(() => props.initialEditing
        ?? (props.initialTriggers.length + scheduled.length === 0 ? 'new' : null));
    const hostListed = props.initialEditing !== undefined;
    const original = typeof editing === 'number' ? props.initialTriggers[editing] : undefined;
    const when = original ? readTriggerWhen(original.trigger) : null;
    if (editing === 'new') {
        return <AgentInputSelectionPopover open anchorRef={props.anchorRef} maxWidthCap={AUTOMATION_SENTENCE_WIDTH} maxHeightCap={640}
            phonePresentation="sheet" accessibilityLabel={t('workflows.triggers.section.title')}
            autoFocusOnOpen onRequestClose={props.onRequestClose}>
            {({ maxHeight, presentation }) => <NewSessionAutomationSentence maxHeight={maxHeight}
                titled={presentation !== 'sheet'}
                {...(props.newSessionAutomation ? { newSession: props.newSessionAutomation } : {})}
                thisSessionUnavailable={props.thisSessionUnavailable}
                initialTriggerRunsOn={props.initialTriggerRunsOn}
                onChooseWorkflow={props.allowWorkflowTarget
                    ? (workflowWhen) => setEditing({ workflowWhen }) : undefined}
                onAddThisSession={(entry) => props.onInitialTriggersChange((current) => [...current, entry])}
                onDone={props.onRequestClose}
                onCancel={() => hostListed || props.initialTriggers.length + scheduled.length === 0 ? props.onRequestClose() : setEditing(null)} />}
        </AgentInputSelectionPopover>;
    }
    if (editing !== null && typeof editing === 'object') {
        return <NewSessionTriggerEditor {...props} workflowWhen={editing.workflowWhen} />;
    }
    if (typeof editing === 'number' && original && when) {
        return <NewSessionTriggerEditor {...props} editing={editing} original={original} when={when} />;
    }
    return <NewSessionTriggerList {...props} scheduled={scheduled} setEditing={setEditing} />;
}

function NewSessionTriggerEditor(props: InitialTriggersProps & Readonly<{
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
}> & (Readonly<{
    editing: number;
    original: SessionInitialTriggerV1;
    when: TriggerWhenValue;
    workflowWhen?: undefined;
}> | Readonly<{
    editing?: undefined;
    original?: undefined;
    when?: undefined;
    workflowWhen: TriggerWhenValue;
}>)): React.ReactElement {
    const { editing, original, when, workflowWhen } = props;
    const [project, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(original?.project ?? null);
    const needsPlacement = props.initialTriggerRunsOn !== undefined;
    const activeScope = useActiveServerAccountScope();
    const libraryEnabled = props.serverId === null || (activeScope !== null
        && areServerProfileIdentifiersEquivalent(activeScope.serverId, props.serverId));
    const options = useTriggerThenOptions({ libraryEnabled });
    const libraryNotice = libraryEnabled ? null : <Item testID="new-session-triggers-library-unavailable"
        mode="info" title={t('workflows.triggers.then.workflow')} showChevron={false} subtitleLines={0}
        subtitle={t('workflows.triggers.creation.savedWorkflowsUnavailable')} />;
    return <TriggerPopover testID="new-session-trigger-popover" anchorRef={props.anchorRef}
            onRequestClose={props.onRequestClose} creatingSession sessionId={null}
            shell={AgentInputSelectionPopover}
            whenKinds={['sessionStarts', ...SESSION_TRIGGER_WHEN_KINDS.filter((kind) => kind !== 'sessionStarts')]}
            unavailableKinds={{ prComment: t('workflows.triggers.kindDescription.pullRequestUnavailable'),
                ciFailed: t('workflows.triggers.kindDescription.pullRequestUnavailable') }}
            initial={original && when ? { when, enabled: original.trigger.enabled,
                then: readTriggerThen(original.target, undefined, original.inputs ?? {}) } : null}
            {...(workflowWhen ? {
                initialWhen: workflowWhen,
                initialThenKind: 'runWorkflow',
                submitLabel: t('workflows.triggers.composerSentence.add'),
            } : {})}
            workflowOptions={options.workflowOptions} machineId={needsPlacement ? project?.machineId : props.machineId} serverId={props.serverId}
            hostComplete={!needsPlacement || project !== null}
            setRows={needsPlacement ? <TriggerRunsOnRow testID="new-session-trigger-runs-on" target={project}
                onChange={setProject} accountLifetime={props.initialTriggerRunsOn}
                description={t('workflows.triggers.editor.runsOnAccountDescription')} /> : undefined}
            libraryWorkflowsAvailable={libraryEnabled} afterRows={libraryNotice}
            onSubmit={async (value, write) => {
                if (!write.trigger || !write.target) return;
                // The compact editor does not author lifecycle policies or run-context overrides.
                const trigger = original?.trigger.kind === 'sessionLifecycle' && write.trigger.kind === 'sessionLifecycle'
                    && when?.kind === value.when.kind
                    ? { ...write.trigger, events: original.trigger.events, policy: original.trigger.policy } : write.trigger;
                const entry = SessionInitialTriggerV1Schema.parse({
                    ...original, trigger, target: write.target, inputs: write.inputs, ...(project ? { project } : {}),
                });
                return props.onInitialTriggersChange((current) => workflowWhen ? [...current, entry]
                    : current.map((value, index) => index === editing ? entry : value));
            }}
            {...(original ? {
                onToggleEnabled: { enabled: original.trigger.enabled, onPress: () => props.onInitialTriggersChange((current) => current.map((entry, index) =>
                    index === editing ? { ...entry, trigger: { ...entry.trigger, enabled: !original.trigger.enabled } } : entry)) },
                onDelete: async () => props.onInitialTriggersChange((current) => current.filter((_, index) => index !== editing)),
            } : {})} />;
}

function NewSessionTriggerList(props: InitialTriggersProps & Readonly<{
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
    scheduled: NonNullable<NewSessionAutomationControls['triggers']>;
    setEditing: (value: number | 'new') => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const workflowReferences = React.useMemo(() => props.initialTriggers.flatMap((entry) => {
        const then = readTriggerThen(entry.target, undefined, entry.inputs ?? {});
        return then.kind === 'runWorkflow' && then.ref !== null ? [then.ref] : [];
    }), [props.initialTriggers]);
    const { title: resolveWorkflowTitle } = useWorkflowReferenceTitleRead(workflowReferences);
    const replaceScheduled = props.newSessionAutomation?.replaceTriggers;
    return <AgentInputSelectionPopover open anchorRef={props.anchorRef} maxWidthCap={AUTOMATION_SENTENCE_WIDTH} maxHeightCap={640}
        phonePresentation="sheet" accessibilityLabel={t('workflows.triggers.section.title')}
        autoFocusOnOpen onRequestClose={props.onRequestClose}>
        {({ maxHeight, presentation }) => <AgentInputPopoverSurface maxHeight={maxHeight}>
            {/* The automations this composer will make, each removable, then Add another (lab `fAuto` chip). */}
                {presentation === 'sheet' ? null : <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.listTitle}>
                    {t('workflows.triggers.section.title')}</Text>}
                {props.scheduled.length > 0 ? <ItemGroup surface="none">
                    {props.scheduled.map((row) => <Item key={row.clientId} testID={`new-session-automation-row:${row.clientId}`}
                        title={formatTriggerSummary(row.definition)} subtitle={t('workflows.triggers.composerSentence.listNewSession')}
                        showChevron={false}
                        rightElement={replaceScheduled ? <IconButton testID={`new-session-automation-row:${row.clientId}-remove`}
                            iconName="x" variant="plain" accessibilityLabel={`${t('common.remove')}: ${formatTriggerSummary(row.definition)}`}
                            onPress={() => replaceScheduled(props.scheduled.filter((candidate) => candidate.clientId !== row.clientId))} /> : undefined} />)}
                </ItemGroup> : null}
                {props.initialTriggers.length > 0 ? <ItemGroup surface="none" title={t('workflows.triggers.card.sessionScope.session.title')}>
                    {props.initialTriggers.map((entry, index) => {
                        const rowId = `new-session-trigger-draft:${index}`;
                        return <TriggerRow key={rowId} testID={rowId}
                            title={describeTriggerTarget(entry.target, resolveWorkflowTitle)}
                            qualifier={formatTriggerSummary(entry.trigger)} enabled={entry.trigger.enabled}
                            {...(readTriggerWhen(entry.trigger) ? { onPress: () => props.setEditing(index) } : {})}
                            onToggle={(enabled) => props.onInitialTriggersChange((current) => current.map((value, itemIndex) =>
                                itemIndex === index ? { ...value, trigger: { ...value.trigger, enabled } } : value))}
                            menuActions={[{ id: `${rowId}-remove`, title: t('common.remove'), icon: 'x',
                                onPress: () => props.onInitialTriggersChange((current) => current.filter((_, itemIndex) => itemIndex !== index)),
                            }]} />;
                    })}
                </ItemGroup> : null}
                <MenuGroupSeparator />
                <ItemGroup surface="none">
                    <Item testID="new-session-triggers-add" title={t('workflows.triggers.composerSentence.addAnother')}
                        icon={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                        showChevron={false} onPress={() => props.setEditing('new')} />
                </ItemGroup>
        </AgentInputPopoverSurface>}
    </AgentInputSelectionPopover>;
}

const styles = StyleSheet.create((theme) => ({
    listTitle: {
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s4,
    },
}));
