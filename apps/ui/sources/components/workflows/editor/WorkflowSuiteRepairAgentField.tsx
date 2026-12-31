import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringControlFacts, SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { workflowDefaultsChooseAgent } from '@/sync/domains/workflows/workflowAuthoring';
import { withoutWorkflowAuthoringEngine } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { useWorkflowDefaultEngineWriters } from './useWorkflowDefaultEngineWriters';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';

const styles = StyleSheet.create((theme) => ({
    field: { gap: theme.space.s4 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

const FIELDS: readonly SessionAuthoringFieldId[] = Object.freeze(['agentTarget']);
const readDefaults = (draft: WorkflowEditorDraft) => draft.defaults;

/**
 * The Agent that looks for a suite's repairs, beside their switch: the suite's own default Agent, in a suite where
 * nothing else uses it (`readSuiteRepairAgentPlace`). Roles aren't offered: a Role that only Agent steps read names no
 * Agent for the search.
 */
export function WorkflowSuiteRepairAgentField(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    testID: string;
}>): React.ReactElement {
    const { draftStore, editable, onChange } = props;
    const defaults = useWorkflowEditorSelector(draftStore, readDefaults);
    const values = React.useMemo(() => resolveWorkflowStepSelectionV1({ defaults, purpose: 'authoring' }).selection, [defaults]);
    const { changeField, changeFields } = useWorkflowDefaultEngineWriters(props);
    const chosen = workflowDefaultsChooseAgent(defaults);
    const leadingOptions = React.useMemo(() => {
        const label = t('workflowSuites.settings.repairAgentTest');
        return [{ quiet: true, selected: !chosen, valueLabel: label, option: { id: 'test-agent', label, onSelectImmediate: () => {
            if (!editable) return;
            const draft = draftStore.get();
            onChange({ ...draft, defaults: withoutWorkflowAuthoringEngine(draft.defaults) });
        } } }];
    }, [chosen, draftStore, editable, onChange]);
    return renderWorkflowCardFieldRow('repair-agent', t('workflowSuites.settings.repairAgent'),
        <View style={styles.field}>
            <SessionAuthoringControls presentation={editable ? 'selects' : 'values'} disabled={!editable} fields={FIELDS} values={values}
                engine={readWorkflowEngineChoiceV1(defaults)} engineLeadingOptions={leadingOptions}
                onChangeFields={changeFields} onChangeField={changeField}
                {...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts })} testIDPrefix={props.testID} />
            {chosen ? null : <Text testID={`${props.testID}-note`} style={styles.note}>{t('workflowSuites.settings.repairAgentTestNote')}</Text>}
        </View>);
}
