import type { BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { isPortableRelativePath } from '@happier-dev/protocol/filesystem/portablePathSegment';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readSuiteStartingState, setSuiteOutsideServices, type SuiteOutsideService, type SuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { readInlineAnswers, readRecordedAnswerDetails } from './suiteRecordedAnswers';
import { SuiteNoPlace } from './SuitePickSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { describeRecordingBlocker, recordedAt } from './suiteStartingStatePresentation';
import type { SuiteStartingStateSources } from './suiteStartingStateSources';
import type { SuiteAnswerRecording } from './useSuiteAnswerRecording';
import { useSuiteRead } from './useSuiteRead';

/** Reads and writes one service of the suite; writing keeps every other service as it stands. */
export function useSuiteService(draftStore: WorkflowEditorDraftStore, serviceId: string): SuiteOutsideService | null {
    const json = useWorkflowEditorSelector(draftStore, draft => JSON.stringify(readSuiteStartingState(draft).services.find(service => service.id === serviceId) ?? null));
    return React.useMemo(() => JSON.parse(json) as SuiteOutsideService | null, [json]);
}

/** Every other service stays as it stands; one that only a run has seen joins them with its first choice. */
export const putSuiteService = (services: SuiteOutsideServices, next: SuiteOutsideService): SuiteOutsideServices =>
    services.some(({ id }) => id === next.id) ? services.map(service => service.id === next.id ? next : service) : [...services, next];

export function writeSuiteService({ draftStore, onChange }: Pick<SuiteSheetTarget, 'draftStore' | 'onChange'>, serviceId: string, next: SuiteOutsideService | null): void {
    const draft = draftStore.get();
    const { services } = readSuiteStartingState(draft);
    onChange(setSuiteOutsideServices(draft, next ? putSuiteService(services, next) : services.filter(({ id }) => id !== serviceId)));
}

/** The file of the project a service's answers are saved in; it is taken once the person leaves the field. */
export function RecordingFileField(props: SuiteSheetTarget & Readonly<{ service: BrowserRequestServiceV1 }>): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const saved = props.service.recordingFile ?? '';
    const [text, setText] = React.useState(saved);
    React.useEffect(() => setText(saved), [saved]);
    const path = text.trim();
    const wrong = path !== '' && !isPortableRelativePath(path);
    const take = () => {
        if (wrong || path === saved) return;
        const { recordingFile: _previous, ...service } = props.service;
        writeSuiteService(props, service.id, path === '' ? service : { ...service, recordingFile: path });
    };
    return (
        <HappierField label={t('workflowSuites.start.answersFile')} theme={fieldTheme}>
            <FieldTextInput testID={`${props.testID}-file`} accessibilityLabel={t('workflowSuites.start.answersFile')} monospace autoCapitalize="none" value={text}
                placeholder=".happier/recordings/checkout.har" onChangeText={setText} onBlur={take} onSubmitEditing={take}
                error={wrong ? t('workflowSuites.start.answersFileInvalid') : null} />
        </HappierField>
    );
}

/** What the service's file holds, read while it is on screen. */
export function useSuiteRecording(sources: SuiteStartingStateSources | null, service: BrowserRequestServiceV1 | null, savedBy: string | null) {
    const file = service?.mode === 'answers' ? service.recordingFile : undefined;
    const readFile = sources?.readFile;
    // A Run that recorded again leaves a new file under the same name.
    const text = useSuiteRead(React.useMemo(() => file && readFile ? (signal: AbortSignal) => readFile(file, signal) : null, [file, readFile, savedBy]));
    const recording = React.useMemo(() => text.value === null || service === null ? null : readRecordedAnswerDetails(text.value, service), [service, text.value]);
    return { ...text, file, recording, reading: file !== undefined && sources !== null && text.value === null && text.error === null };
}

const readWhole = (recording: SuiteAnswerRecording) => recording;
type AnswersSheetProps = SuiteSheetProps & Readonly<{ serviceId: string; editable: boolean }>;

/** A plain fact under the answers: what was done with them, or where they are kept. */
function AnswersFact(props: Readonly<{ icon: IconName; title?: string; path?: boolean; text: string; children?: React.ReactNode; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    // Beside a file's name on a phone, the links would break the name in two.
    const phone = useDeviceType() === 'phone';
    const links = <View style={styles.links}>{props.children}</View>;
    return (
        <View testID={props.testID} style={styles.fact}>
            <Icon name={props.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <View style={styles.what}>
                {props.title === undefined ? null : <Text variant={props.path ? 'meta' : 'body'} style={props.path ? styles.path : styles.title}>{props.title}</Text>}
                <Text variant="meta" style={styles.quiet}>{props.text}</Text>
                {phone && props.children ? links : null}
            </View>
            {phone ? null : links}
        </View>
    );
}

/** What a run replays for one service, as its file (or the suite itself) holds it. */
function AnswersSheet(props: AnswersSheetProps): React.ReactElement {
    const { draftStore, editable, onClose, serviceId, sources, testID } = props;
    const { theme } = useUnistyles();
    const [naming, setNaming] = React.useState(false);
    const service = useSuiteService(draftStore, serviceId);
    const recorder = useWorkflowEditorSelector(props.recording, readWhole);
    const blocker = useWorkflowEditorSelector(draftStore, draft => describeRecordingBlocker(draft, serviceId));
    const phone = useDeviceType() === 'phone';
    const text = useSuiteRecording(sources, service, recorder.savedBy);
    const { file, reading: loading, recording } = text;
    const readCommit = sources?.readRecordingCommit;
    // A folder without source control, or a computer that can't say, leaves the line without the words.
    const committed = useSuiteRead(React.useMemo(() => file && readCommit ? (signal: AbortSignal) => readCommit(file, signal) : null, [file, readCommit])).value;
    const answers = service === null ? [] : [...readInlineAnswers(service), ...(recording?.answers ?? [])];
    const commit = async () => {
        if (!file || !sources) return;
        Modal.hideAll();
        if (!await sources.openRecordingCommit(file)) void Modal.alertAsync(t('common.error'), t('common.requestFailed'));
    };
    const title = t('workflowSuites.start.answersTitle', { name: service?.name ?? '' });
    const subtitle = recording?.firstRequestAt ? t('workflowSuites.start.answersFrom', { when: recordedAt(recording.firstRequestAt) }) : t('workflowSuites.start.answersLead');
    // The services stand behind this sheet and show how the recording goes.
    const again = !editable || service === null || recorder.record === null ? null : {
        testID: `${testID}-record`, title: t('workflowSuites.start.recordAgain'), display: 'secondary' as const, disabled: recorder.active !== null || blocker !== null,
        leading: <Icon name="radio-button" size={ICON_SIZE.xs} color={theme.colors.text.primary} />,
        onPress: () => { recorder.record?.(serviceId); onClose(); },
    };
    const footer = (
        <ModalCardFooterActions {...(again === null ? {} : phone ? { cancel: again, phoneCancel: true } : { lead: <RoundButton {...again} /> })}>
            <RoundButton testID={`${testID}-done`} title={t('common.done')} onPress={onClose} />
        </ModalCardFooterActions>
    );
    // The field to name another file stands only where there is nothing to show, or the person asked for it.
    const nothing = text.error !== null || (answers.length === 0 && !loading);
    return (
        <SuiteSheetBody width="rows" setChrome={props.setChrome} title={title} subtitle={subtitle} testID={testID} footer={footer}>
            {service === null || !editable || !(naming || nothing) ? null : <RecordingFileField {...props} service={service} />}
            {file && sources === null ? <SuiteNoPlace testID={testID} />
                : text.error !== null ? <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={text.error} action={{ label: t('common.retry'), onPress: text.retry }} />
                    : loading ? <SurfaceStateCard testID={`${testID}-loading`} kind="loading" size="line" title={t('common.loading')} />
                        : answers.length === 0 ? (
                            <SurfaceStateCard testID={`${testID}-empty`} kind="empty" size="line" title={t('workflowSuites.start.noAnswers')} reason={file ? t('workflowSuites.start.noAnswersNote') : null} />
                        ) : (
                            <>
                                <ItemGroup header="none" surface="sheet" constrainToContentWidth={false}>
                                    <View testID={`${testID}-list`}>
                                        {answers.map((answer, index) => (
                                            <View key={index} style={[styles.answer, index === 0 ? null : styles.ruled]}>
                                                <Text variant="micro" style={styles.method}>{answer.method}</Text>
                                                <Text variant="meta" style={[styles.path, styles.what]} numberOfLines={1}>{answer.path}{answer.hasQuery ? <Text variant="meta" style={styles.masked}>?…</Text> : null}</Text>
                                                {answer.status >= 400 ? <Text variant="meta" style={styles.refused}>{answer.status}</Text> : null}
                                                <Text variant="meta" style={styles.size}>{answer.bytes === null ? '' : formatAppDataBytes(answer.bytes, { kind: 'storage' })}</Text>
                                            </View>
                                        ))}
                                    </View>
                                </ItemGroup>
                                <View style={styles.factRows}>
                                    <AnswersFact testID={`${testID}-keys`} icon="key" text={t(file ? 'workflowSuites.start.keysMaskedFileNote' : 'workflowSuites.start.keysMaskedNote')} />
                                    {!file ? null : <AnswersFact testID={`${testID}-kept`} icon="file" path title={file} text={[t('workflowSuites.start.besideCode'), committed === false ? t('workflowSuites.start.notCommitted') : null].filter(Boolean).join(' · ')}>
                                            {!editable || committed !== false ? null : <TextLinkButton testID={`${testID}-commit`} size="meta" tone="strong" label={t('workflowSuites.start.commit')} onPress={() => void commit()} />}
                                            {!editable || naming ? null : <TextLinkButton testID={`${testID}-rename`} size="meta" label={t('common.change')} onPress={() => setNaming(true)} />}
                                    </AnswersFact>}
                                </View>
                            </>
                        )}
            {again === null || recorder.active !== null || blocker === null ? null : <Text testID={`${testID}-blocked`} variant="meta" style={styles.blocked}>{blocker}</Text>}
        </SuiteSheetBody>
    );
}

export const showSuiteAnswersSheet = (target: SuiteSheetTarget, service: BrowserRequestServiceV1, editable: boolean): void =>
    showSuiteSheet<AnswersSheetProps>(AnswersSheet, { title: t('workflowSuites.start.answersTitle', { name: service.name }), subtitle: t('workflowSuites.start.answersLead'), width: 'rows' },
        { ...target, serviceId: service.id, editable });

const styles = StyleSheet.create(theme => ({
    answer: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s8 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    // OPTIONS is the longest method a browser sends; every path starts behind the same column.
    method: { width: 52, color: theme.colors.text.tertiary, ...Typography.mono() },
    what: { flex: 1, minWidth: 0 },
    path: { color: theme.colors.text.primary, ...Typography.mono() },
    masked: { color: theme.colors.text.tertiary, ...Typography.mono() },
    size: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'], textAlign: 'right' },
    refused: { color: theme.colors.state.danger.textForeground, fontVariant: ['tabular-nums'] },
    links: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    factRows: { gap: theme.space.s12, paddingHorizontal: theme.space.s4 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    title: { color: theme.colors.text.primary, ...Typography.default('medium') },
    blocked: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s4 },
    quiet: { color: theme.colors.text.secondary },
}));
