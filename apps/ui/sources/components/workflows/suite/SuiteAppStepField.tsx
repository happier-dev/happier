import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { momentStepName } from './suiteStartingStatePresentation';

/** Asks which of the services a suite starts is its app. Nothing is chosen beforehand: a wrong guess would give the app's settings to another service. */
export function SuiteAppStepField(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    stepIds: readonly string[];
    selectedId: string | null;
    onSelect: (stepId: string) => void;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const draft = props.draftStore.get();
    const items = props.stepIds.flatMap(id => {
        const block = findWorkflowBlock(draft, id);
        return block ? [{ id, title: momentStepName(block).text }] : [];
    });
    const chosen = items.find(item => item.id === props.selectedId);
    return (
        <FlowSelectField testID={props.testID} label={t('workflowSuites.start.whichApp')} items={items} selectedId={chosen?.id ?? null} prompt={!chosen}
            value={chosen?.title ?? t('workflowSuites.start.chooseInbox')} onSelect={props.onSelect}
            leading={chosen ? <Icon name="hard-drives" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> : undefined} />
    );
}
