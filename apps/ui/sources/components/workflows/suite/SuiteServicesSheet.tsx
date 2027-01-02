import { BrowserRequestRulesV1Schema, type BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { HappierField, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { randomUUID } from '@/platform/randomUUID';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { isFakedWithoutAnswers, readSuiteStartingState, setSuiteOutsideServices, type SuiteOutsideService } from '@/sync/domains/workflows/workflowSuiteStartingState';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useWorkflowEditorSelector } from '../editor/workflowEditorDraftStore';
import { RecordingFileField, showSuiteAnswersSheet, useSuiteRecording, useSuiteService, writeSuiteService } from './SuiteAnswersSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { describeLaunch, launchNeeds, showSuiteServiceLaunchSheet, useSuiteLaunchChoices, type SuiteLaunchChoices, type SuiteLaunchMode } from './SuiteServiceLaunchSheet';
import { anyLaunchRefusal, describeRecordingBlocker, describeServiceRun } from './suiteStartingStatePresentation';
import type { SuiteAnswerRecording } from './useSuiteAnswerRecording';

const MODES = ['passThrough', 'test', 'answers', 'caught', 'block'] as const satisfies readonly (BrowserRequestServiceV1['mode'] | SuiteLaunchMode)[];
type Mode = (typeof MODES)[number];
const MODE_MENU_PX = 346;
const modeWords = (mode: Mode) => mode === 'passThrough' ? { title: t('workflowSuites.start.live'), subtitle: t('workflowSuites.start.liveNote') }
    : mode === 'answers' ? { title: t('workflowSuites.start.faked'), subtitle: t('workflowSuites.start.fakedNote') }
        : mode === 'test' ? { title: t('workflowSuites.start.test'), subtitle: t('workflowSuites.start.testNote') }
            : mode === 'caught' ? { title: t('workflowSuites.start.caught'), subtitle: t('workflowSuites.start.caughtNote') }
                : { title: t('workflowSuites.start.blocked'), subtitle: t('workflowSuites.start.blockedNote') };

/** The host a person knows the service by; an unusual scheme stays in sight. */
const shownAddress = (origins: readonly string[]) => origins.map(origin => origin.replace(/^https:\/\//u, '')).join(', ');

/** A service a run has seen is known by its host alone, so its address says the whole name. */
const namedByHost = ({ name, origins }: BrowserRequestServiceV1) => origins.length === 1 && origins[0]!.replace(/^https?:\/\//u, '').replace(/:\d+$/u, '') === name;

const readSeen = (recording: SuiteAnswerRecording) => recording.seen;
const readWhole = (recording: SuiteAnswerRecording) => recording;

function ServiceRow(props: SuiteSheetTarget & Readonly<{ serviceId: string; /** What the newest run saw of it, while the suite doesn't have it. */ seen: SuiteOutsideService | null; editable: boolean; first: boolean; choices: SuiteLaunchChoices }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const phone = useDeviceType() === 'phone';
    const own = useSuiteService(props.draftStore, props.serviceId);
    const service = own ?? props.seen;
    const suiteName = useWorkflowEditorSelector(props.draftStore, readSuiteName);
    const recording = useWorkflowEditorSelector(props.recording, readWhole);
    const refused = useWorkflowEditorSelector(props.draftStore, anyLaunchRefusal);
    const blocker = useWorkflowEditorSelector(props.draftStore, draft => describeRecordingBlocker(draft, props.serviceId));
    const saved = useSuiteRecording(props.sources, service, recording.savedBy);
    if (service === null) return null;
    const testID = `${props.testID}-service:${service.id}`;
    const chosen: Mode = service.launch?.mode ?? service.mode;
    const withoutAnswers = isFakedWithoutAnswers(service);
    const active = recording.active?.serviceId === service.id ? recording.active : null;
    const unsaved = active === null && recording.unsaved?.serviceId === service.id ? recording.unsaved.reason : null;
    const records = withoutAnswers && props.editable ? recording.record : null;
    // While another one records, that is what holds this one back.
    const blocked = records && recording.active === null ? blocker : null;
    const names = withoutAnswers && props.editable && !records && !active;
    const said = saved.error ?? (records ? t('workflowSuites.start.notRecorded') : service.launch ? describeLaunch(service.launch, props.choices) : describeServiceRun(service, saved.recording));
    const takeFile = async () => {
        const recordingFile = await props.sources?.chooseFile();
        const current = readSuiteStartingState(props.draftStore.get()).services.find(({ id }) => id === service.id) ?? props.seen;
        if (!recordingFile || !current) return;
        // As after a recording: the file is all the service answers from.
        const { answers: _answers, launch: _launch, unanswered: _unanswered, ...rest } = current;
        writeSuiteService(props, service.id, { ...rest, mode: 'answers', recordingFile });
    };
    const choose = (id: string) => {
        if (id === 'file') return void takeFile();
        if (id === 'remove') return writeSuiteService(props, service.id, null);
        const mode = MODES.find(known => known === id);
        // What only a run has seen is Live already, without the suite saying so.
        if (!mode || (own === null && mode === 'passThrough')) return;
        if (mode === 'test' || mode === 'caught') return showSuiteServiceLaunchSheet({ ...props, testID: `${testID}-${mode}` }, service, mode);
        const { unanswered: _previous, launch: _launch, ...rest } = service;
        // The answers stay with the service, so choosing it back brings them back.
        writeSuiteService(props, service.id, mode === 'answers' && !service.launch ? { ...service, mode } : { ...rest, mode });
    };
    const words = modeWords(chosen).title;
    const action = active ? !props.editable ? null : (
        <RoundButton testID={`${testID}-stop`} display="secondary" size="small" title={t('common.stop')} disabled={active.stop === null} onPress={() => active.stop?.()} />
    ) : records ? (
        <RoundButton testID={`${testID}-record`} display="secondary" size="small" title={t('workflowSuites.start.record')} disabled={recording.active !== null || blocker !== null}
            leading={<Icon name="radio-button" size={ICON_SIZE.xs} color={theme.colors.text.primary} />} onPress={() => records(service.id)} />
    ) : service.mode !== 'answers' || withoutAnswers ? null : (
        <View><TextLinkButton testID={`${testID}-answers`} label={t('workflowSuites.start.seeAnswers')} size="meta" tone="strong"
            onPress={() => showSuiteAnswersSheet({ ...props, testID: `${testID}-saved` }, service, props.editable, saved.retry)} /></View>
    );
    return (
        <View testID={testID} style={[styles.row, phone ? styles.rowPhone : null, props.first ? null : styles.ruled]}>
            <View style={[styles.head, phone ? styles.headPhone : null]}>
                <View style={styles.what}>
                    <View style={styles.glyph}><Icon name={chosen === 'caught' ? 'envelope' : 'globe'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /></View>
                    {/* One fact a line, so that a button never changes how tall the row is; on a phone it stands beside the name alone. */}
                    <View style={styles.facts}>
                        <View style={phone ? styles.namePhone : null}>
                            <Text variant="body" style={[styles.title, phone ? styles.what : null]}>{namedByHost(service) ? shownAddress(service.origins) : service.name}</Text>
                            {phone ? action : null}
                        </View>
                        {namedByHost(service) ? null : <Text variant="meta" style={styles.host}>{shownAddress(service.origins)}</Text>}
                        {active || (withoutAnswers && unsaved) ? null : <Text variant="meta" style={styles.sentence}>{said}</Text>}
                    </View>
                    {phone ? null : action}
                </View>
                {!props.editable ? <Text variant="body" style={styles.mode}>{words}</Text> : (
                    <View style={phone ? styles.modePhone : styles.mode}>
                        <DropdownMenu testID={`${testID}-mode-menu`} open={open} onOpenChange={setOpen} selectedId={chosen} separateCategories matchTriggerWidth={false} minWidth={MODE_MENU_PX} maxWidthCap={MODE_MENU_PX} popoverAnchorAlign="end"
                            popoverPhonePresentation="sheet" popoverAccessibilityLabel={service.name}
                            items={[...MODES.map(mode => {
                                // What can't work for this service stays in the list, with what it needs.
                                const needs = mode === 'test' || mode === 'caught' ? refused ?? launchNeeds(props, service, mode, props.choices) : null;
                                return { id: mode, ...modeWords(mode), subtitleLines: 3, category: 'mode', checked: mode === chosen, ...(needs === null ? {} : { subtitle: needs, disabled: mode !== chosen }) };
                            }),
                                { id: 'file', title: t('workflowSuites.start.answersFilePick'), category: 'more', ...(props.sources === null ? { subtitle: t('workflowSuites.start.noPlace'), disabled: true } : {}) },
                                ...(own === null ? [] : [{ id: 'remove', title: t('workflowSuites.start.removeService'), destructive: true, category: 'more' }])]}
                            onSelect={choose}
                            trigger={({ toggle }) => (
                                <HappierPressable testID={`${testID}-mode`} accessibilityRole="button" accessibilityLabel={[service.name, words].join('. ')} expanded={open} onPress={toggle}>
                                    {renderDropdownItemTriggerRightElement({ detail: words, open, detailColor: theme.colors.text.secondary, chevronColor: theme.colors.text.secondary,
                                        field: resolveFieldBoxColors(theme, open ? 'focused' : 'idle'), fieldSpan: 'row' })}
                                </HappierPressable>
                            )} />
                    </View>
                )}
            </View>
            {active || unsaved || blocked || names ? (
                <View style={styles.beneath}>
                    {active ? (
                        <View style={styles.recording} accessibilityLiveRegion="polite">
                            <ActivitySpinner size={ICON_SIZE.xxs} />
                            <Text testID={`${testID}-recording`} variant="meta" style={[styles.sentence, styles.recordingWords]}>{active.count === null ? t('workflowSuites.start.recordingOn', { name: suiteName })
                                : t('workflowSuites.start.recordingCount', { name: suiteName, count: active.count })}</Text>
                        </View>
                    ) : null}
                    {unsaved ? <Text testID={`${testID}-unsaved`} accessibilityLiveRegion="polite" variant="meta" style={styles.sentence}>{unsaved}</Text> : null}
                    {blocked ? <Text testID={`${testID}-blocked`} variant="meta" style={styles.sentence}>{blocked}</Text> : null}
                    {names ? <View style={styles.file}><RecordingFileField {...props} testID={testID} service={service} /></View> : null}
                </View>
            ) : null}
        </View>
    );
}

/** A name and an address; it joins the list as Live, which is what the app does today. */
function NewService(props: SuiteSheetTarget & Readonly<{ onDone: () => void }>): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const [name, setName] = React.useState('');
    const [address, setAddress] = React.useState('');
    const [error, setError] = React.useState<string | null>(null);
    const testID = `${props.testID}-new`;
    const add = () => {
        const draft = props.draftStore.get();
        const typed = address.trim().replace(/\/+$/u, '');
        const service: BrowserRequestServiceV1 = { id: randomUUID(), name: name.trim(), origins: [/^https?:\/\//iu.test(typed) ? typed : `https://${typed}`], mode: 'passThrough' };
        const { services } = readSuiteStartingState(draft);
        if (typed === '' || !BrowserRequestRulesV1Schema.safeParse({ v: 1, services: [service] }).success) return setError(t('workflowSuites.start.addressInvalid'));
        // What the app itself gets for a service (`launch`) is no part of the rules for its address.
        const rules = services.map(({ launch: _launch, ...rule }) => rule);
        if (!BrowserRequestRulesV1Schema.safeParse({ v: 1, services: [...rules, service] }).success) return setError(t('workflowSuites.start.addressTaken'));
        props.onChange(setSuiteOutsideServices(draft, [...services, service]));
        props.onDone();
    };
    return (
        <View testID={testID} style={styles.form}>
            <View style={styles.pair}>
                <View style={styles.name}>
                    <HappierField label={t('common.name')} theme={fieldTheme}>
                        <FieldTextInput testID={`${testID}-name`} accessibilityLabel={t('common.name')} value={name} onChangeText={setName} autoFocus />
                    </HappierField>
                </View>
                <View style={styles.address}>
                    <HappierField label={t('workflowSuites.start.address')} theme={fieldTheme}>
                        <FieldTextInput testID={`${testID}-address`} accessibilityLabel={t('workflowSuites.start.address')} value={address} autoCapitalize="none" keyboardType="url"
                            placeholder="https://api.example.com" onChangeText={value => { setAddress(value); setError(null); }} error={error}
                            onSubmitEditing={() => { if (name.trim() !== '') add(); }} />
                    </HappierField>
                </View>
            </View>
            <View style={styles.actions}>
                <RoundButton testID={`${testID}-cancel`} display="ghost" size="small" title={t('common.cancel')} onPress={props.onDone} />
                <RoundButton testID={`${testID}-add`} display="secondary" size="small" title={t('common.add')} disabled={name.trim() === ''} onPress={add} />
            </View>
        </View>
    );
}

const readSuiteName = (draft: WorkflowEditorDraft) => draft.name.trim() || t('workflowSuites.page.newSuite');
type ServicesSheetProps = SuiteSheetProps & Readonly<{ editable: boolean }>;
const readServiceIds = (draft: WorkflowEditorDraft) => JSON.stringify(readSuiteStartingState(draft).services.map(service => service.id));

/** Every service the app reaches beyond itself, and what a run does with it. Each choice is the suite's at once. */
function ServicesSheet(props: ServicesSheetProps): React.ReactElement {
    const { onClose, testID } = props;
    const idsJson = useWorkflowEditorSelector(props.draftStore, readServiceIds);
    const ids = React.useMemo(() => JSON.parse(idsJson) as readonly string[], [idsJson]);
    const seen = useWorkflowEditorSelector(props.recording, readSeen);
    const rows = [...ids.map(id => ({ id, seen: null })), ...seen.filter(({ id }) => !ids.includes(id)).map(service => ({ id: service.id, seen: service }))];
    const suggests = rows.length > ids.length;
    const choices = useSuiteLaunchChoices(props.sources);
    const [adding, setAdding] = React.useState(false);
    const target: SuiteSheetTarget = { draftStore: props.draftStore, onChange: props.onChange, sources: props.sources, recording: props.recording, testID };
    const footer = React.useMemo(() => (
        <ModalCardFooterActions note={suggests ? t('workflowSuites.start.fromLastRun') : null}><RoundButton testID={`${testID}-done`} title={t('common.done')} onPress={onClose} /></ModalCardFooterActions>
    ), [onClose, suggests, testID]);
    return (
        <SuiteSheetBody width="rows" setChrome={props.setChrome} title={t('workflowSuites.start.services')} subtitle={t('workflowSuites.start.servicesLead')} testID={testID} footer={footer}>
            {rows.length > 0 || adding ? null : (
                <SurfaceStateCard testID={`${testID}-empty`} kind="empty" size="line" title={t('workflowSuites.start.noOutside')} reason={t('workflowSuites.start.noOutsideNote')} />
            )}
            <ItemGroup header="none" surface="sheet" constrainToContentWidth={false}>
                {rows.map((row, index) => <ServiceRow key={row.id} {...target} serviceId={row.id} seen={row.seen} editable={props.editable} first={index === 0} choices={choices} />)}
                {!props.editable ? null : (
                    <View style={rows.length > 0 ? styles.ruled : null}>
                        {adding ? <NewService {...target} onDone={() => setAdding(false)} />
                            : <ItemAddRow testID={`${testID}-add`} title={t('workflowSuites.start.newService')} onPress={() => setAdding(true)} />}
                    </View>
                )}
            </ItemGroup>
        </SuiteSheetBody>
    );
}

export const showSuiteServicesSheet = (target: SuiteSheetTarget, editable: boolean): void =>
    showSuiteSheet<ServicesSheetProps>(ServicesSheet, { title: t('workflowSuites.start.services'), subtitle: t('workflowSuites.start.servicesLead'), width: 'rows' }, { ...target, editable });

const styles = StyleSheet.create(theme => ({
    // The edges and the icon column of the "Add a service" row below, which is an ordinary list row.
    row: { minHeight: 56, justifyContent: 'center', paddingVertical: theme.space.s10, paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx },
    rowPhone: { gap: theme.space.s4 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    headPhone: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s8 },
    beneath: { gap: theme.space.s2, paddingStart: PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    what: { flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    glyph: { width: PAGE_LIST_METRICS.rowLeadingColumnPx, alignItems: 'center', marginEnd: PAGE_LIST_METRICS.rowLeadingGapPx - theme.space.s12 },
    facts: { flex: 1, minWidth: 0 },
    // As tall as the small button it can hold.
    namePhone: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 28 },
    title: { color: theme.colors.text.primary, ...Typography.default('medium') },
    host: { color: theme.colors.text.tertiary },
    sentence: { color: theme.colors.text.secondary },
    recording: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    recordingWords: { flexShrink: 1 },
    file: { marginTop: theme.space.s4 },
    mode: { width: 196, color: theme.colors.text.primary },
    modePhone: { marginStart: PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx },
    form: { gap: theme.space.s12, paddingVertical: theme.space.s14, paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx },
    pair: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12 },
    name: { flexGrow: 1, flexBasis: 160 },
    address: { flexGrow: 2, flexBasis: 240 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
