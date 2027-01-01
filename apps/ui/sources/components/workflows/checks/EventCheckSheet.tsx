import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext, ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { TriggerPluginEventRows } from '@/components/workflows/triggers/TriggerPluginEventRows';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { WorkflowTriggerRunHistory } from '@/components/workflows/triggers/WorkflowTriggerRunHistory';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { CheckedEvent } from './CheckEventRows';
import { CheckSendTo } from './CheckSendTo';
import { checkSentenceStyle, keepWhole } from './CheckSentence';
import { CheckOnLine } from './CheckSettings';
import { buildEventCheckPatch, buildEventCheckWrite, type EventWhen, type readEventCheck } from './eventCheck';
import { CheckMessagePreview, VIEW_CHECK_SHEET } from './ViewCheckSheet';
import { isCheckOn } from './viewCheck';

const n = 'projects.deployments.monitoring.metric' as const;

export type EventCheckSheetProps = Readonly<{
    event: CheckedEvent;
    existing?: Readonly<{ set: WorkflowTriggerSetV1; check: NonNullable<ReturnType<typeof readEventCheck>> }>;
    lifetime: ServerAccountScopeLifetime;
}>;

/** Tell me when something happens in a connected service: the window of every other check, over that event. */
export function showEventCheckSheet(props: EventCheckSheetProps): void {
    Modal.show({ component: EventCheckSheet, ...VIEW_CHECK_SHEET, props });
}

export function EventCheckSheet(props: EventCheckSheetProps & CustomModalInjectedProps) {
    const { event, existing, lifetime, onClose } = props;
    const seed = useSavedSource(existing?.check, lifetime);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    return <EventCheckForm {...props} seed={seed} source={existing?.check.when ?? { kind: 'pluginEvent', value: null, eventRef: event.eventRef }}
        history={existing ? <WorkflowTriggerRunHistory automationId={existing.set.automationId} triggerId={existing.check.trigger.id} accountLifetime={lifetime} triggerName={event.title} /> : null} />;
}

/** Reads a saved check once while its window opens: how its source is doing, and which one it is, which only its private setup says. */
function useSavedSource(check: NonNullable<EventCheckSheetProps['existing']>['check'] | undefined, lifetime: ServerAccountScopeLifetime): PluginEventAutomationEditSeed | null {
    const [seed, setSeed] = React.useState<PluginEventAutomationEditSeed | null>(null);
    React.useEffect(() => {
        if (!check) return;
        let alive = true;
        // Without it the window says that a source is set, and its setup says why it can't be read.
        void sync.getAutomationPluginEventEditSeed(check.automationId, check.trigger.id, { accountLifetime: lifetime }).then(read => { if (alive) setSeed(read); }, () => {});
        // History says why it can't see now from the held check, which a list may not have read; another Account's it reads itself.
        const active = captureActiveServerAccountScopeLifetime();
        if (active && areServerAccountScopesEqual(active.scope, lifetime.scope)) void sync.refreshAutomationDefinitionDetail(check.automationId, { afterTriggerMutation: true }).catch(() => null);
        return () => { alive = false; };
    }, [check, lifetime]);
    return seed;
}

/** The event begins a line of its own, so the words before it never break in the middle. */
const eventSentence = (title: string) => t(`${n}.eventSentence`, { name: `\n${keepWhole(title)}` }).replace(/\s+\n/u, '\n');

const readWatcher = ({ value, watcherMachineId }: EventWhen): string | null => value === null ? watcherMachineId ?? null
    : 'watcherMaterializationRef' in value.observationTransport ? value.observationTransport.watcherMaterializationRef.machineId : null;

export function EventCheckForm(props: EventCheckSheetProps & CustomModalInjectedProps & Readonly<{
    /** What is followed when the window opens. A new event has no source yet: that is asked first. */
    source: EventWhen;
    /** The private setup of a saved source, once it is read. */
    seed?: PluginEventAutomationEditSeed | null;
    /** What a saved check saw, and why it can't see now. */
    history: React.ReactNode;
}>) {
    const { event, existing, lifetime, setChrome, onClose } = props;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const gutter = useFlowSheetGutterPx();
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const { serverId } = lifetime.scope;
    const stored = existing?.check;
    const [when, setWhen] = React.useState(props.source);
    const [settingUp, setSettingUp] = React.useState(!existing && props.source.value === null);
    // The setup reports its result and then closes in one press, before this renders again.
    const hasSource = React.useRef(!settingUp);
    const sourceName = when.value?.displayLabel ?? props.seed?.source.displayLabel ?? when.displayLabel ?? null;
    // Until a saved source is named, the words stand as they were saved.
    const usualWords = sourceName ? t(`${n}.scriptFrom`, { script: sourceName }) : stored?.then.message ?? event.title;
    // Only what somebody wrote: the usual words follow the source.
    const [ownTitle, setOwnTitle] = React.useState(stored && stored.then.title !== event.title ? stored.then.title : '');
    const [writtenWords, setOwnWords] = React.useState<string | null>(null);
    const ownWords = writtenWords ?? (stored && stored.then.message !== usualWords ? stored.then.message : '');
    const [sendTo, setSendTo] = React.useState<React.ComponentProps<typeof CheckSendTo>['selected']>(stored?.then.channels ?? []);
    const [enabled, setEnabled] = React.useState(existing ? isCheckOn(existing.set) : true);
    const [pending, setPending] = React.useState<'save' | 'stop' | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);

    const watcherId = readWatcher(when);
    const watcherName = useServerScopedMachineLabel(serverId, watcherId) ?? t('viewChecks.thisComputer');
    const machineId = watcherId ?? event.machineId;
    const channels = useNotifyMeChannelOptions(true, lifetime);
    const channelOptions = channels.result?.kind === 'ready' ? channels.result.options : [];
    const further = sendTo.filter(({ channelId }) => channelId !== BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID).map(({ channelId, destination }) =>
        formatNotificationSendTo(channelOptions.find(option => option.value === channelId)?.label ?? channelId, destination));
    const where = further.length === 0 ? t('viewChecks.where') : [t('viewChecks.phone'), t('viewChecks.inbox'), ...further].join(', ');

    const title = ownTitle.trim() ? ownTitle : event.title;
    const message = ownWords.trim() ? ownWords : usualWords;
    const then = React.useMemo(() => ({ kind: 'notifyMe', title, message, channels: [...sendTo], ...(stored?.then.stepId ? { stepId: stored.then.stepId } : {}) } as const),
        [title, message, sendTo, stored]);
    const project = React.useMemo(() => machineId === null ? null : { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 }, [machineId]);
    const write = React.useMemo(() => existing || !project ? null : buildEventCheckWrite({ when, then, project, enabled }), [existing, project, when, then, enabled]);
    const patch = React.useMemo(() => existing ? buildEventCheckPatch({ when, then, enabled }) : null, [existing, when, then, enabled]);
    const ready = (write ?? patch) !== null;
    const missing = project === null && !existing ? t(`${n}.askedNoComputer`) : null;

    const act = React.useCallback(async (kind: 'save' | 'stop', run: () => Promise<unknown>, fallback: string) => {
        setPending(kind);
        setFailure(null);
        try {
            await run();
            onClose();
        } catch (error) {
            setFailure(resolveWorkflowProblemPresentation(error).message || fallback);
        } finally {
            setPending(null);
        }
    }, [onClose]);
    const save = React.useCallback(() => {
        if (write) void act('save', () => addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: event.title }) }, { accountLifetime: lifetime }), t('viewChecks.saveFailed'));
        else if (patch && existing) void act('save', () => updateWorkflowTrigger({ automationId: existing.set.automationId, triggerId: existing.check.trigger.id,
            expectedRevision: existing.set.revision, patch }, { previousSet: existing.set, accountLifetime: lifetime }), t('viewChecks.saveFailed'));
    }, [write, patch, existing, act, event.title, lifetime]);
    const stop = React.useCallback(async () => {
        if (!existing || !await Modal.confirm(t('viewChecks.stopTitle'), t('viewChecks.stopBody'), { confirmText: t('viewChecks.stop'), destructive: true })) return;
        await act('stop', () => removeWorkflowTrigger({ automationId: existing.set.automationId }, { confirmed: true, accountLifetime: lifetime }), t('viewChecks.stopFailed'));
    }, [existing, act, lifetime]);

    React.useEffect(() => {
        const line = failure ?? missing;
        const sentence = <Text style={checkSentenceStyle}>{eventSentence(event.title)}</Text>;
        // The setup brings its own Cancel and Done.
        if (settingUp) setChrome?.({ kind: 'card', header: 'question', screenKey: 'setup', subtitle: null, title: sentence });
        else setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', subtitle: null, title: sentence,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} phoneCancel status={line} statusTestID="view-check.status" note={null}
                lead={line ? undefined : existing ? <TextLinkButton testID="view-check.stop" size="meta" label={t('viewChecks.stop')} onPress={() => { void stop(); }} />
                    : <View style={styles.where}>
                        <Icon name="bell" size={14} color={theme.colors.text.secondary} />
                        <Text testID="view-check.where" variant="meta" numberOfLines={1} style={[styles.quiet, styles.whereWords]}>{where}</Text>
                    </View>}>
                <RoundButton testID="view-check.submit" title={t(existing ? 'common.save' : 'viewChecks.start')} disabled={!ready || pending !== null}
                    accessibilityHint={missing ?? undefined} loading={pending === 'save'} onPress={save} />
            </ModalCardFooterActions> });
    }, [setChrome, settingUp, failure, missing, event.title, onClose, existing, stop, where, ready, pending, save, styles, theme]);

    const source = <TriggerPluginEventRows testID="view-check.event" when={when} machineId={machineId} serverId={serverId} accountLifetime={lifetime} eventTitle={event.title}
        eventEdit={existing ? { automationId: existing.set.automationId, triggerId: existing.check.trigger.id } : undefined} initialEventEditSeed={props.seed ?? undefined} editorPresentation="inFlow" editing={settingUp}
        onChange={next => { if (next.kind !== 'pluginEvent') return; hasSource.current = true; setWhen(next); }}
        onEditingChange={next => { if (next || hasSource.current) setSettingUp(next); else onClose(); }}
        renderEntry={({ detail, onPress }) => <Item testID="view-check.source" title={detail && detail === sourceName ? t(`${n}.scriptFrom`, { script: detail }) : detail ?? t('workflows.triggers.card.source')}
            subtitle={watcherId ? t('viewChecks.computerLooks', { computer: watcherName }) : undefined} titleLines={0} onPress={onPress} />} />;

    return <CorePluginUiPresentationScope><ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {settingUp ? source : <>
                {props.history ?? <Text testID="view-check.would" variant="reading" style={styles.would}>{t(`${n}.askedNext`)}</Text>}
                <View style={styles.part}>
                    <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.then')}</Text>
                    <View style={phone ? styles.stack : styles.beside}>
                        <CheckMessagePreview title={title} text={message} label={t('viewChecks.asExample')} curve={null} />
                        <View style={styles.fields}><FieldCardRowsContext.Provider value>
                            <FieldValueItem testID="view-check.title" fieldTestID="view-check.title.field" title={t('viewChecks.messageTitle')} accessoryLayout="stacked"
                                value={ownTitle} committedValue={ownTitle} allowEmpty placeholder={event.title} onDraftChange={setOwnTitle} onCommit={setOwnTitle} />
                            <FieldValueItem testID="view-check.words" fieldTestID="view-check.words.field" title={t('viewChecks.messageText')} accessoryLayout="stacked"
                                value={ownWords} committedValue={ownWords} allowEmpty placeholder={usualWords} onDraftChange={setOwnWords} onCommit={setOwnWords} />
                            <CheckSendTo testID="view-check.to" selected={sendTo} machineId={machineId} onChange={setSendTo} homeTells={false} options={channelOptions}
                                failure={channels.result?.kind === 'failed' ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null} />
                            <Text variant="meta" style={styles.quiet}>{t('viewChecks.noAi')}</Text>
                        </FieldCardRowsContext.Provider></View>
                    </View>
                    {existing ? <TextLinkButton testID="view-check.workflow" size="body" icon="tree-structure" trailingIcon="caret-right" label={t('viewChecks.openWorkflow')} onPress={() => {
                        onClose();
                        router.push(resolveTriggerEditorHref({ automationId: existing.set.automationId, triggerId: existing.check.trigger.id, serverId }));
                    }} /> : null}
                </View>
                <View style={styles.settings}>
                    <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.settings')}</Text>
                    <ItemGroup header="none">
                        {source}
                        {existing ? <CheckOnLine enabled={enabled} onEnabledChange={setEnabled} /> : null}
                    </ItemGroup>
                </View>
            </>}
        </View>
    </ListPresentationProvider></CorePluginUiPresentationScope>;
}

const stylesheet = StyleSheet.create(theme => ({
    body: { gap: theme.space.s24 },
    part: { gap: theme.space.s12 },
    settings: { gap: theme.space.s4 },
    would: { alignSelf: 'center', maxWidth: 400, textAlign: 'center' },
    beside: { flexDirection: 'row', gap: theme.space.s16 },
    stack: { gap: theme.space.s16 },
    fields: { flex: 1, minWidth: 0, gap: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    where: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1, minWidth: 0 },
    whereWords: { flexShrink: 1 },
}));
