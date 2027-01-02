import * as React from 'react';
import { View } from 'react-native';
import { HappierBodyEdgeContext, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { asIconName } from '@/components/ui/icons/asIconName';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { ThenRows } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerPluginEventRows } from '@/components/workflows/triggers/TriggerPluginEventRows';
import { useWorkflowTriggerEventOptions } from '@/components/workflows/triggers/useWorkflowTriggerEventOptions';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { readWorkflowTriggerStartId } from '@/components/workflows/triggers/workflowTriggerStarts';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { useServerScopedMachineLabel, useSession } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { EventStrip } from './EventStrip';
import { OnlyYou } from './OnlyYou';
import type { RepeatResultWrite } from './repeatResult';
import {
    buildRepeatResultEventSwitch,
    buildRepeatResultEventWrite,
    readRepeatResultEvent,
    readRepeatResultEventChoices,
    writeRepeatResultEvent,
    type RepeatResultEventChoice,
    type SavedRepeatResultEvent,
} from './repeatResultEvent';
import { useRepeatChatProject, useRepeatSessionReader } from './RepeatResultSheet';
import { useRepeatResultOrigin } from './useRepeatResultOrigin';

const TEST_ID = 'repeat-event';
/** One more than fits beside the strip without scrolling: from here on a name is faster typed than found. */
const SEARCH_FROM = 8;
const noInput = () => {};

type EventWhen = RepeatResultEventChoice['when'];
type SheetProps = Readonly<{ row: ReturnedResultRow; sessionId: string; lifetime: ServerAccountScopeLifetime }>;
/** `choose`: nothing is on. `on`: just turned on. `change`: on already, opened again. */
type Step = 'choose' | 'on' | 'change';

/** "What should bring a report?" (lab agents-at-work, story 4): one like this result whenever something happens. */
export function showRepeatResultEventSheet(props: SheetProps): void {
    Modal.show({
        component: RepeatResultEventSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: TEST_ID },
        props,
    });
}

/** What the plugins on the conversation's own computer can tell about. Read only while somebody looks. */
export function useRepeatResultEventOptions(serverId: string, sessionId: string, lifetime: ServerAccountScopeLifetime | null, enabled: boolean):
    ReturnType<typeof useWorkflowTriggerEventOptions> & Readonly<{ machineId: string | null }> {
    const machineId = useRepeatChatProject(serverId, sessionId)?.machineId ?? null;
    return { machineId, ...useWorkflowTriggerEventOptions({ machineId, serverId, enabled, accountLifetime: lifetime }) };
}

/** What the saved event is called; its own catalog names it, and what this device still knows of it when that can't be read. */
export function readRepeatResultEventName(saved: SavedRepeatResultEvent, events: Parameters<typeof readRepeatResultEventChoices>[1], place: Readonly<{ machineId: string | null; serverId: string }>): string {
    const { eventRef } = saved.when;
    const listed = eventRef ? events.find(event => event.eventRef.pluginId === eventRef.pluginId && event.eventRef.localId === eventRef.localId) : undefined;
    const trigger = saved.set.triggers.find(({ id }) => id === saved.eventEdit.triggerId);
    return listed?.title ?? (trigger?.kind === 'pluginEvent' ? formatTriggerSummary(trigger, { form: 'name', ...place }) : t('workflows.triggers.kind.pluginEvent'));
}

/** Writes it, and turns its set on as well where that was off as a whole. */
async function writeOn(write: RepeatResultWrite, lifetime: ServerAccountScopeLifetime, existing: SavedRepeatResultEvent | null) {
    const { set } = await writeRepeatResultEvent(write, lifetime, existing);
    return set.enabled ? set : (await writeAccountTriggerEnabled(set, null, true, lifetime)).set;
}

function RepeatResultEventSheet(props: SheetProps & CustomModalInjectedProps) {
    const { sessionId, lifetime, onClose } = props;
    const query = React.useMemo((): WorkflowTriggerListRequestV1 => ({ lifetimeSession: { sessionId } }), [sessionId]);
    const read = useWorkflowTriggerSets(query, lifetime);
    // The one it opened with stays its subject; turning one on makes it that one.
    const [held, setHeld] = React.useState<SavedRepeatResultEvent | null | undefined>(undefined);
    const subject = held === undefined ? read.status === 'ready' ? readRepeatResultEvent(read.sets, sessionId) : undefined : held;
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    const waiting = subject === undefined;
    return <RepeatResultEventForm key={waiting ? 'waiting' : 'form'} {...props} saved={subject ?? null} waiting={waiting}
        onRetry={waiting && read.status === 'failed' ? read.retry : null} onSaved={setHeld} acknowledge={read.acknowledge} />;
}

function RepeatResultEventForm(props: SheetProps & CustomModalInjectedProps & Readonly<{
    saved: SavedRepeatResultEvent | null;
    /** It isn't known yet whether one is on. */
    waiting: boolean;
    onRetry: (() => void) | null;
    onSaved: (saved: SavedRepeatResultEvent | null) => void;
    acknowledge: ReturnType<typeof useWorkflowTriggerSets>['acknowledge'];
}>) {
    const { row, sessionId, lifetime, saved, waiting, onRetry, onSaved, acknowledge, setChrome, onClose } = props;
    const { serverId } = lifetime.scope;
    const { theme } = useUnistyles();
    const radioTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const phone = useViewportClass() === 'compact';
    const [now] = React.useState(() => Date.now());
    const readSession = useRepeatSessionReader(row.serverId, sessionId);
    const sessionKnown = useSession(sessionId, row.serverId) !== null;
    const { sources, prompt: asked } = useRepeatResultOrigin(row, readSession);
    const catalog = useRepeatResultEventOptions(row.serverId, sessionId, lifetime, true);
    const machineName = useServerScopedMachineLabel(row.serverId, catalog.machineId);

    const savedId = saved ? readWorkflowTriggerStartId(saved.when) ?? null : null;
    const [step, setStep] = React.useState<Step>(saved?.on ? 'change' : 'choose');
    const [chosenId, setChosenId] = React.useState(savedId);
    // What was set up stays with its event while somebody looks at the others.
    const [drafts, setDrafts] = React.useState<Readonly<Record<string, EventWhen>>>({});
    const [settingUp, setSettingUp] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const [written, setWritten] = React.useState('');
    const [pending, setPending] = React.useState<'save' | 'off' | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);

    const offered = React.useMemo(() => readRepeatResultEventChoices(sessionId, catalog.events, sources), [sessionId, catalog.events, sources]);
    const savedName = saved ? readRepeatResultEventName(saved, catalog.events, { machineId: catalog.machineId, serverId }) : null;
    // The one that is on stays here when its plugin is gone or its computer is off.
    const options = React.useMemo((): readonly (Pick<RepeatResultEventChoice, 'id' | 'title' | 'when' | 'glyph'> & Partial<RepeatResultEventChoice>)[] =>
        saved && savedId && savedName && !offered.some(({ id }) => id === savedId) ? [{ id: savedId, title: savedName, when: saved.when, glyph: 'lightning' }, ...offered] : offered,
    [offered, saved, savedId, savedName]);
    const chosen = options.find(({ id }) => id === chosenId) ?? null;
    const ofSaved = chosen !== null && chosen.id === savedId;
    const draft = chosen ? drafts[chosen.id] : undefined;
    const when = chosen ? draft ?? (ofSaved && saved ? saved.when : chosen.when) : null;
    const hasSource = when !== null && (when.value !== null || ofSaved);
    const unchanged = step === 'change' && ofSaved && draft === undefined;
    // Who asked for the result isn't always recorded: then the person says what the report is about.
    const asksPrompt = saved === null && hasSource && asked.trim() === '';
    const prompt = asked.trim() === '' ? written : asked;
    const write = React.useMemo(() => waiting || when === null || !hasSource || unchanged ? null
        : buildRepeatResultEventWrite({ sessionId, result: row, prompt, when, existing: saved }), [waiting, when, hasSource, unchanged, sessionId, row, prompt, saved]);

    const act = React.useCallback(async (kind: 'save' | 'off', run: () => Promise<void>) => {
        setPending(kind);
        setProblem(null);
        try {
            await run();
            fireAndForget(sync.refreshAutomations());
        } catch (error) {
            setProblem(resolveWorkflowProblemPresentation(error).message);
        } finally {
            setPending(null);
        }
    }, []);
    const onSave = React.useCallback(() => {
        if (unchanged) setStep('on');
        else if (write) void act('save', async () => {
            const set = await writeOn(write, lifetime, saved);
            acknowledge(set);
            onSaved(readRepeatResultEvent([set], sessionId));
            setDrafts({});
            setStep('on');
        });
    }, [unchanged, write, act, lifetime, saved, acknowledge, onSaved, sessionId]);
    const onTurnOff = React.useCallback(() => {
        if (!saved) return;
        void act('off', async () => {
            const { set } = await writeRepeatResultEvent(buildRepeatResultEventSwitch(saved, false), lifetime, saved);
            acknowledge(set);
            onClose();
            const key = `${TEST_ID}:${set.automationId}`;
            const off: SavedRepeatResultEvent = { ...saved, set, on: false };
            publishPresentationNotice({ key, message: t('repeatResult.event.turnedOff'), severity: 'info', undo: { label: t('common.undo'), run: () => {
                void writeOn(buildRepeatResultEventSwitch(off, true), lifetime, off).then(() => { fireAndForget(sync.refreshAutomations()); },
                    error => publishPresentationNotice({ key, message: resolveWorkflowProblemPresentation(error).message, severity: 'error' }));
            } } });
        });
    }, [saved, act, lifetime, acknowledge, onClose]);

    // Only what its own history says came: this product doesn't know when something else would have.
    const history = useWorkflowRunWindow(`trigger:${saved?.eventEdit.triggerId ?? ''}`, { accountLifetime: lifetime, enabled: saved !== null });
    const came = React.useMemo(() => (history.triggerDispositions ?? []).flatMap(entry =>
        entry.disposition === 'admitted_ran' && entry.automationId === saved?.set.automationId ? [entry.observedAt] : []), [history.triggerDispositions, saved]);

    const on = step === 'on';
    const title = on && savedName ? t('repeatResult.event.onTitle', { event: savedName }) : t('repeatResult.event.ask');
    const subtitle = on ? t('repeatResult.event.onBody') : came.length > 0 ? t('repeatResult.event.cameBody') : t('repeatResult.event.askBody');
    const chosenTitle = chosen?.title ?? title;
    const needsPrompt = asksPrompt && written.trim() === '' ? t('repeatResult.needsPrompt') : null;
    const ready = unchanged || write !== null;
    React.useEffect(() => {
        const lead = <OnlyYou text={t('repeatResult.reuse.onlyYouGet')} />;
        // The setup brings its own Cancel and Done.
        if (settingUp) setChrome?.({ kind: 'card', header: 'question', screenKey: 'setup', title: chosenTitle, subtitle: null, footer: null });
        else if (on) setChrome?.({ kind: 'card', header: 'question', screenKey: 'on', title, subtitle,
            footer: <ModalCardFooterActions lead={lead} note={null} phoneCancel cancel={{ testID: `${TEST_ID}.change`, title: t('common.change'), onPress: () => setStep('change') }}>
                <RoundButton testID={`${TEST_ID}.done`} title={t('common.done')} onPress={onClose} />
            </ModalCardFooterActions> });
        else setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', title, subtitle,
            footer: <ModalCardFooterActions lead={problem || needsPrompt ? undefined : lead} status={problem ?? needsPrompt} {...(problem ? { statusTone: 'danger' as const } : {})}
                phoneCancel statusTestID={`${TEST_ID}.status`} note={null}
                cancel={step === 'change' ? { testID: `${TEST_ID}.turn-off`, title: t('repeatResult.turnOff'), disabled: pending !== null, onPress: onTurnOff } : { testID: `${TEST_ID}.cancel`, onPress: onClose }}>
                {chosen && !hasSource ? <RoundButton testID={`${TEST_ID}.set-up`} title={t('common.continue')} disabled={pending !== null} onPress={() => setSettingUp(true)} />
                    : <RoundButton testID={`${TEST_ID}.save`} title={step === 'change' ? t('common.save') : t('repeatResult.turnOn')}
                        disabled={!ready || pending !== null} loading={pending === 'save'} onPress={onSave} />}
            </ModalCardFooterActions> });
    }, [setChrome, settingUp, on, step, title, subtitle, chosenTitle, problem, needsPrompt, pending, chosen, hasSource, ready, onSave, onTurnOff, onClose]);

    const markOf = (option: Pick<RepeatResultEventChoice, 'glyph'> & Partial<RepeatResultEventChoice>, size: number) =>
        <Icon name={asIconName(option.sourceIcon) ?? option.glyph} size={size} color={theme.colors.text.primary} />;
    const wanted = query.trim().toLocaleLowerCase();
    const shown = options.filter(({ title: name, pluginName }) => `${name}\n${pluginName ?? ''}`.toLocaleLowerCase().includes(wanted));
    const loading = (waiting && onRetry === null) || !sessionKnown || catalog.status === 'loading';
    const unavailable = !waiting && catalog.status === 'unavailable';

    if (settingUp && chosen && when) return <CorePluginUiPresentationScope><ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <TriggerPluginEventRows testID={`${TEST_ID}.source`} when={when} machineId={catalog.machineId} serverId={serverId} accountLifetime={lifetime} eventTitle={chosen.title}
                eventEdit={ofSaved ? saved?.eventEdit : undefined} editorPresentation="inFlow" editing
                onChange={next => { if (next.kind === 'pluginEvent') { setProblem(null); setDrafts(current => ({ ...current, [chosen.id]: next })); } }}
                onEditingChange={setSettingUp} renderEntry={() => null} />
        </View>
    </ListPresentationProvider></CorePluginUiPresentationScope>;
    return <CorePluginUiPresentationScope><View style={[styles.body, { paddingHorizontal: gutter }]}>
        <EventStrip testID={`${TEST_ID}.strip`} now={now} came={came} mark={chosen ? markOf(options.find(({ id }) => id === savedId) ?? chosen, 17) : null} dim={!on && !ofSaved} phone={phone} />
        {on ? null : <>
            {options.length >= SEARCH_FROM ? <CompactSearchField testID={`${TEST_ID}.search`} value={query} onChangeText={setQuery} placeholder={t('automations.form.trigger.searchEvents')} /> : null}
            {shown.length > 0 || loading ? <HappierRadioChoiceList presentation="open" theme={radioTheme} accessibilityLabel={t('repeatResult.event.choices')} testIDPrefix={`${TEST_ID}.choice`}
                disabled={pending !== null} value={chosenId} onChange={id => { setProblem(null); setChosenId(id); }}
                {...(loading && shown.length === 0 ? { loadingRows: { count: 3, leading: true, testID: `${TEST_ID}.loading` } } : {})}
                options={waiting ? [] : shown.map(option => ({
                    id: option.id, title: option.title, leading: markOf(option, 18),
                    ...(option.description || option.pluginName ? { description: option.description || (option.pluginName ?? undefined) } : {}),
                    ...(option.id === chosenId && hasSource ? { detail: <View style={styles.source}><TextLinkButton testID={`${TEST_ID}.edit-source`} size="meta"
                        label={when?.value?.displayLabel ?? t('workflows.triggers.popover.editEvent')} trailingIcon="caret-right" onPress={() => setSettingUp(true)} /></View> } : {}),
                }))} /> : null}
            <HappierBodyEdgeContext.Provider value>
                {onRetry ? <SurfaceStateCard testID={`${TEST_ID}.read-failed`} kind="error" size="line" title={t('automations.form.trigger.eventCatalogUnavailable')}
                    action={{ label: t('common.retry'), onPress: onRetry, testID: `${TEST_ID}.read-retry` }} /> : null}
                {unavailable ? <SurfaceStateCard testID={`${TEST_ID}.failed`} kind="error" size="line" title={t('automations.form.trigger.eventCatalogUnavailable')}
                    action={{ label: t('common.retry'), onPress: catalog.retry, testID: `${TEST_ID}.retry` }} /> : null}
                {!loading && !unavailable && !onRetry && shown.length === 0 ? <SurfaceStateCard testID={`${TEST_ID}.empty`} kind="empty" size="line"
                    title={wanted ? t('projects.deployments.monitoring.metric.pickNone', { query: query.trim() })
                        : machineName ? t('automations.form.trigger.noEventSourcesOnMachine', { machine: machineName }) : t('automations.form.trigger.noEligibleEvents')} /> : null}
            </HappierBodyEdgeContext.Provider>
            {asksPrompt ? <ListPresentationProvider value="page" pageInsets="contained"><ItemGroup surface="none" constrainToContentWidth={false}>
                <ThenRows testID={TEST_ID} scope="session" then={{ kind: 'sendPrompt', prompt: written }} onChange={then => { if (then.kind === 'sendPrompt') setWritten(then.prompt); }}
                    workflowOptions={NO_OPTIONS} sendToOptions={null} sendToFailure={null} machineId={catalog.machineId} serverId={serverId} directory={null}
                    workflowFields={NO_OPTIONS} rawInputText={NO_TEXT} onChangeInputText={noInput} onChangeInputValue={noInput} pending={pending !== null} />
            </ItemGroup></ListPresentationProvider> : null}
        </>}
    </View></CorePluginUiPresentationScope>;
}

const NO_OPTIONS: readonly never[] = Object.freeze([]);
const NO_TEXT: Readonly<Record<string, string>> = Object.freeze({});

const styles = StyleSheet.create((theme) => ({
    body: { paddingTop: theme.space.s12, paddingBottom: theme.space.s12, gap: theme.space.s8 },
    source: { alignItems: 'flex-start', paddingTop: theme.space.s4 },
}));
