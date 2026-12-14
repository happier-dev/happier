import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { formatWorkflowValueReference } from '../presentation/workflowValuePresentation';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';
import { WorkflowValuePicker } from './WorkflowValuePicker';

const OBSERVATION_CONSUMER = Object.freeze({ kind: 'workflow_observation' } as const);
const readDraft = (draft: WorkflowEditorDraft) => draft;
// Picker choices and imported reference labels read these authored lists, never execution defaults or page metadata.
const sameReferenceDraft = (left: WorkflowEditorDraft, right: WorkflowEditorDraft) =>
    left.inputs === right.inputs && left.blocks === right.blocks
    && left.onRunFailure === right.onRunFailure && left.alwaysAtEnd === right.alwaysAtEnd
    && left.observationFingerprint === right.observationFingerprint;
const styles = StyleSheet.create((theme) => ({
    field: { gap: theme.space.s4 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
    value: { ...Typography.variant('label'), color: theme.colors.text.primary },
}));

/** Mounted only while More settings is expanded; definition edits remain the editor draft owner's. */
export function WorkflowObservationFingerprintField(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    testID: string;
}>): React.ReactElement {
    const draft = useWorkflowEditorSelector(props.draftStore, readDraft, sameReferenceDraft);
    const reference = draft.observationFingerprint ?? null;
    const label = t('workflows.page.sections.observationFingerprint');
    return renderWorkflowCardFieldRow('observation', label,
        <View style={styles.field}>
            {!props.editable ? <Text style={styles.value}>{reference === null
                ? t('workflows.page.blocks.notSet') : formatWorkflowValueReference(draft, reference)}</Text>
                : <WorkflowValuePicker draft={draft} consumerBlockId={OBSERVATION_CONSUMER} reference={reference}
                    label={label} testID={props.testID} pathTestID={`${props.testID}-path`}
                    onChange={next => props.onChange({ ...props.draftStore.get(), observationFingerprint: next })} />}
            <Text style={styles.note}>{t('workflows.page.sections.observationFingerprintNote')}</Text>
            {!props.editable || reference === null ? null : <TextLinkButton
                label={t('workflows.page.blocks.clear')} testID={`${props.testID}-clear`}
                onPress={() => {
                    const { observationFingerprint: _removed, ...next } = props.draftStore.get();
                    props.onChange(next);
                }} />}
        </View>);
}
