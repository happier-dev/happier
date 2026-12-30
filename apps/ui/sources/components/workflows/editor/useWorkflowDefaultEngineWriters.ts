import { setWorkflowDefaultField } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import * as React from 'react';

import type { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import {
    readSessionAuthoringAgentTargetValue,
    retireUnavailableSessionAuthoringRuntimeDescriptor,
    type SessionAuthoringControlFacts,
} from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { withWorkflowAuthoringEngine, withWorkflowAuthoringEngineFields } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import type { WorkflowEditorDraftStore } from './workflowEditorDraftStore';

type Controls = React.ComponentProps<typeof SessionAuthoringControls>;

/** The one writer of the workflow's own Agent, model and permissions, for every place that offers their picker. */
export function useWorkflowDefaultEngineWriters(params: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    authoringFacts: SessionAuthoringControlFacts | undefined;
}>): Readonly<{
    changeEngine: NonNullable<Controls['onChangeEngine']>;
    changeFields: NonNullable<Controls['onChangeFields']>;
    changeField: Controls['onChangeField'];
}> {
    const { authoringFacts, editable, onChange } = params;
    const readDraft = params.draftStore.get;
    const changeEngine = React.useCallback<NonNullable<Controls['onChangeEngine']>>((engine) => {
        if (!editable) return;
        const draft = readDraft();
        onChange({ ...draft, defaults: withWorkflowAuthoringEngine(draft.defaults, engine) });
    }, [editable, onChange, readDraft]);
    const changeFields = React.useCallback<NonNullable<Controls['onChangeFields']>>((fields) => {
        if (!editable) return;
        const draft = readDraft();
        let next = { ...draft, defaults: withWorkflowAuthoringEngineFields(draft.defaults, fields) };
        const retired = retireUnavailableSessionAuthoringRuntimeDescriptor({
            runtimeDescriptorV1: draft.defaults.runtimeDescriptorV1,
            agentTarget: fields.agentTarget ?? draft.defaults.agentTarget, facts: authoringFacts,
        });
        if (retired !== draft.defaults.runtimeDescriptorV1) next = setWorkflowDefaultField(next, 'runtimeDescriptorV1', retired);
        onChange(next);
    }, [authoringFacts, editable, onChange, readDraft]);
    const changeField = React.useCallback<Controls['onChangeField']>((field, value) => {
        if (!editable) return;
        const draft = readDraft();
        let next = setWorkflowDefaultField(draft, field, value);
        if (field === 'agentTarget') {
            const retired = retireUnavailableSessionAuthoringRuntimeDescriptor({
                runtimeDescriptorV1: draft.defaults.runtimeDescriptorV1,
                agentTarget: readSessionAuthoringAgentTargetValue(value),
                facts: authoringFacts,
            });
            if (retired !== draft.defaults.runtimeDescriptorV1) next = setWorkflowDefaultField(next, 'runtimeDescriptorV1', retired);
        }
        onChange(next);
    }, [authoringFacts, editable, onChange, readDraft]);
    return { changeEngine, changeFields, changeField };
}
