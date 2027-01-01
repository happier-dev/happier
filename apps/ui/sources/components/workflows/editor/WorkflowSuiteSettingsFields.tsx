import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteRepairAgentPlace } from '@/sync/domains/workflows/workflowSuiteRepairAgent';
import { t } from '@/text';

import { useWorkflowPullRequestChoices } from './useWorkflowPullRequestChoices';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';
import { WorkflowFieldPair, WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowSuiteRepairAgentField } from './WorkflowSuiteRepairAgentField';
import { useWorkflowSettingsReveal, type WorkflowSettingsReveal } from './workflowSettingsReveal';

const styles = StyleSheet.create((theme) => ({
    choices: { gap: theme.space.s8 },
    field: { gap: theme.space.s4, alignItems: 'flex-start' },
    part: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary, paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

const readPurpose = (draft: WorkflowEditorDraft) => draft.purpose;
const readRepairs = (draft: WorkflowEditorDraft) => draft.automaticLocatorRepair !== false;

/**
 * What a suite does by itself once its tests ran. A choice that is the default leaves the definition saying nothing.
 * A test started by its own pull request trigger posts its result too.
 */
export function WorkflowSuiteSettingsFields(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    reveal: WorkflowSettingsReveal | null | undefined;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const purpose = useWorkflowEditorSelector(props.draftStore, readPurpose);
    const repairs = useWorkflowEditorSelector(props.draftStore, readRepairs);
    const repairAgentPlace = useWorkflowEditorSelector(props.draftStore, readSuiteRepairAgentPlace);
    const anchor = React.useRef<View | null>(null);
    useWorkflowSettingsReveal(anchor, 'suite', props.reveal);
    const choices = useWorkflowPullRequestChoices(props);
    const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
    if (purpose === undefined) return null;
    const row = (key: string, label: string, note: string, on: boolean, set: (on: boolean, draft: WorkflowEditorDraft) => WorkflowEditorDraft, more: React.ReactNode = null) =>
        renderWorkflowCardFieldRow(key, label,
            <View style={styles.field}>
                {props.editable ? <Switch testID={`${props.testIDPrefix}-${key}`} accessibilityLabel={label} accessibilityHint={note} value={on}
                    onValueChange={(next) => props.onChange(set(next, props.draftStore.get()))} />
                    : <FieldValueText testID={`${props.testIDPrefix}-${key}`}>{t(on ? 'common.on' : 'common.off')}</FieldValueText>}
                <Text style={styles.note}>{note}</Text>
                {more}
            </View>, 2);
    return (
        <>
            <View ref={anchor} collapsable={false} style={styles.choices}>
                <Text style={styles.part}>{t('workflowSuites.settings.onPullRequest')}</Text>
                {choices.map(({ key, label, note, control }) => (
                    <View key={key} style={[workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null]}>
                        {/* The answers take the room they need, past the width the card's select fields share. */}
                        <WorkflowFieldPair label={label} trackKey={key} labelAlign="control" labelLines={2}
                            note={note === null ? null : <Text testID={`${props.testIDPrefix}-${key}-note`} style={workflowEditorStyles.actionFieldNote}>{note}</Text>}>
                            {control}
                        </WorkflowFieldPair>
                    </View>
                ))}
            </View>
            {purpose !== 'suite' ? null : row('locator-repair', t('workflowSuites.settings.repair'), t('workflowSuites.settings.repairNote'), repairs,
                (on, { automaticLocatorRepair: _previous, ...draft }) => on ? draft : { ...draft, automaticLocatorRepair: false },
                repairAgentPlace !== 'whoRunsIt' ? null : <Text testID={`${props.testIDPrefix}-locator-repair-agent-note`} style={styles.note}>
                    {t('workflowSuites.settings.repairAgentWho', { section: t('workflows.page.sections.groupWho') })}
                </Text>)}
            {repairAgentPlace !== 'repairs' ? null : <WorkflowSuiteRepairAgentField draftStore={props.draftStore} onChange={props.onChange}
                editable={props.editable} authoringFacts={props.authoringFacts} testID={`${props.testIDPrefix}-locator-repair-agent`} />}
        </>
    );
}
