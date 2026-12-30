import { readWorkflowPullRequestPolicyV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteRepairAgentPlace } from '@/sync/domains/workflows/workflowSuiteRepairAgent';
import { t } from '@/text';

import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';
import { WorkflowSuiteRepairAgentField } from './WorkflowSuiteRepairAgentField';
import { useWorkflowSettingsReveal, type WorkflowSettingsReveal } from './workflowSettingsReveal';

const styles = StyleSheet.create((theme) => ({
    field: { gap: theme.space.s4, alignItems: 'flex-start' },
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

const readPurpose = (draft: WorkflowEditorDraft) => draft.purpose;
const readPosts = (draft: WorkflowEditorDraft) => readWorkflowPullRequestPolicyV1(draft.pullRequests).posts;
const readRepairs = (draft: WorkflowEditorDraft) => draft.automaticLocatorRepair !== false;

/**
 * What a suite does by itself once its tests ran. Both are on until somebody switches them off, and back on the
 * definition says nothing again. A test started by its own pull request trigger posts its result too.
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
    const posts = useWorkflowEditorSelector(props.draftStore, readPosts);
    const repairs = useWorkflowEditorSelector(props.draftStore, readRepairs);
    const repairAgentPlace = useWorkflowEditorSelector(props.draftStore, readSuiteRepairAgentPlace);
    const anchor = React.useRef<View | null>(null);
    useWorkflowSettingsReveal(anchor, 'suite', props.reveal);
    if (purpose === undefined) return null;
    const row = (key: string, label: string, note: string, on: boolean, set: (on: boolean, draft: WorkflowEditorDraft) => WorkflowEditorDraft, more: React.ReactNode = null) =>
        renderWorkflowCardFieldRow(key, label,
            <View style={styles.field}>
                <Switch testID={`${props.testIDPrefix}-${key}`} accessibilityLabel={label} accessibilityHint={note} value={on}
                    disabled={!props.editable} onValueChange={(next) => props.onChange(set(next, props.draftStore.get()))} />
                <Text style={styles.note}>{note}</Text>
                {more}
            </View>, 2);
    return (
        <>
            <View ref={anchor} collapsable={false}>
                {row('pull-requests', t('workflowSuites.settings.pullRequest'), t('workflowSuites.settings.pullRequestNote'), posts,
                    (on, { pullRequests: _previous, ...draft }) => on ? draft : { ...draft, pullRequests: { status: false, comment: 'off' } })}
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
