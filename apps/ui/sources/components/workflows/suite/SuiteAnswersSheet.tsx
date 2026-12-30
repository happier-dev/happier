import type { BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { isPortableRelativePath } from '@happier-dev/protocol/filesystem/portablePathSegment';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readSuiteStartingState, setSuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { readInlineAnswers, readRecordedAnswers } from './suiteRecordedAnswers';
import { SuiteNoPlace } from './SuitePickSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { useSuiteRead } from './useSuiteRead';

/** Reads and writes one service of the suite; writing keeps every other service as it stands. */
export function useSuiteService(draftStore: WorkflowEditorDraftStore, serviceId: string): BrowserRequestServiceV1 | null {
    const json = useWorkflowEditorSelector(draftStore, draft => JSON.stringify(readSuiteStartingState(draft).services.find(service => service.id === serviceId) ?? null));
    return React.useMemo(() => JSON.parse(json) as BrowserRequestServiceV1 | null, [json]);
}

export function writeSuiteService({ draftStore, onChange }: Pick<SuiteSheetTarget, 'draftStore' | 'onChange'>, serviceId: string, next: BrowserRequestServiceV1 | null): void {
    const draft = draftStore.get();
    onChange(setSuiteOutsideServices(draft, readSuiteStartingState(draft).services.flatMap(service => service.id !== serviceId ? [service] : next ? [next] : [])));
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

type AnswersSheetProps = SuiteSheetProps & Readonly<{ serviceId: string }>;

/** What a run replays for one service, as its file (or the suite itself) holds it. */
function AnswersSheet(props: AnswersSheetProps): React.ReactElement {
    const { draftStore, onClose, serviceId, sources, testID } = props;
    const service = useSuiteService(draftStore, serviceId);
    const file = service?.recordingFile;
    const readFile = sources?.readFile;
    const read = React.useMemo(() => file && readFile ? (signal: AbortSignal) => readFile(file, signal) : null, [file, readFile]);
    const text = useSuiteRead(read);
    const recorded = React.useMemo(() => text.value === null || service === null ? null : readRecordedAnswers(text.value, service), [service, text.value]);
    const answers = service === null ? [] : [...readInlineAnswers(service), ...(recorded ?? [])];
    const title = t('workflowSuites.start.answersTitle', { name: service?.name ?? '' });
    const subtitle = t('workflowSuites.start.answersLead');
    const footer = (
        <ModalCardFooterActions note={t('workflowSuites.start.keysMaskedNote')}>
            <RoundButton testID={`${testID}-done`} title={t('common.done')} onPress={onClose} />
        </ModalCardFooterActions>
    );
    const loading = read !== null && text.value === null && text.error === null;
    return (
        <SuiteSheetBody wide setChrome={props.setChrome} title={title} subtitle={subtitle} testID={testID} footer={footer}>
            {service === null ? null : <RecordingFileField {...props} service={service} />}
            {file && sources === null ? <SuiteNoPlace testID={testID} />
                : text.error !== null ? <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={text.error} action={{ label: t('common.retry'), onPress: text.retry }} />
                    : loading ? <SurfaceStateCard testID={`${testID}-loading`} kind="loading" size="line" title={t('common.loading')} />
                        : answers.length === 0 ? (
                            <SurfaceStateCard testID={`${testID}-empty`} kind="empty" size="line" title={t('workflowSuites.start.noAnswers')} reason={file ? t('workflowSuites.start.noAnswersNote') : null} />
                        ) : (
                            <ItemGroup header="none" constrainToContentWidth={false}>
                                <View testID={`${testID}-list`}>
                                    {answers.map((answer, index) => (
                                        <View key={index} style={[styles.answer, index === 0 ? null : styles.ruled]}>
                                            <Text variant="meta" style={styles.method}>{answer.method}</Text>
                                            <Text variant="meta" style={styles.path} numberOfLines={2}>{answer.hasQuery ? `${answer.path}?…` : answer.path}</Text>
                                            <Text variant="meta" style={answer.status >= 400 ? styles.refused : styles.quiet}>{answer.status}</Text>
                                            <Text variant="meta" style={[styles.quiet, styles.size]}>{answer.bytes === null ? '' : formatAppDataBytes(answer.bytes, { kind: 'storage' })}</Text>
                                        </View>
                                    ))}
                                </View>
                            </ItemGroup>
                        )}
        </SuiteSheetBody>
    );
}

export const showSuiteAnswersSheet = (target: SuiteSheetTarget, service: BrowserRequestServiceV1): void =>
    showSuiteSheet<AnswersSheetProps>(AnswersSheet, { title: t('workflowSuites.start.answersTitle', { name: service.name }), subtitle: t('workflowSuites.start.answersLead'), wide: true },
        { ...target, serviceId: service.id });

const styles = StyleSheet.create(theme => ({
    answer: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    method: { minWidth: theme.space.s40, color: theme.colors.text.secondary },
    path: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    size: { minWidth: theme.space.s48, textAlign: 'right' },
    refused: { color: theme.colors.state.danger.textForeground, fontVariant: ['tabular-nums'] },
}));
