import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';

const styles = StyleSheet.create((theme) => ({
    field: { gap: theme.space.s4 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

const readPatterns = (draft: WorkflowEditorDraft) => draft.purpose === 'test' ? (draft.pathPatterns ?? []).join('\n') : null;
const parsePatterns = (text: string) => text.split('\n').map(line => line.trim()).filter(line => line !== '');

/** The files a test covers, one pattern per line; a suite that goes by the changed files reads them. Tests only. */
export function WorkflowTestFilesField(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    testID: string;
}>): React.ReactElement | null {
    const saved = useWorkflowEditorSelector(props.draftStore, readPatterns);
    // The line being typed (an empty one, a trailing space) stays until Undo or another edit changes the patterns.
    const [typed, setTyped] = React.useState<string | null>(null);
    if (saved === null) return null;
    const label = t('workflows.page.sections.testFiles');
    return renderWorkflowCardFieldRow('test-files', label,
        <View style={styles.field}>
            {!props.editable ? <FieldValueText testID={props.testID}>{saved || t('workflows.page.blocks.notSet')}</FieldValueText> : <FieldTextInput
                value={typed !== null && parsePatterns(typed).join('\n') === saved ? typed : saved}
                multiline
                placeholder="apps/shop/**"
                accessibilityLabel={label}
                autoCapitalize="none"
                onChangeText={(text) => {
                    setTyped(text);
                    const { pathPatterns: _previous, ...draft } = props.draftStore.get();
                    const pathPatterns = parsePatterns(text);
                    props.onChange(pathPatterns.length === 0 ? draft : { ...draft, pathPatterns });
                }}
                testID={props.testID}
            />}
            <Text style={styles.note}>{t('workflows.page.sections.testFilesNote')}</Text>
        </View>);
}
