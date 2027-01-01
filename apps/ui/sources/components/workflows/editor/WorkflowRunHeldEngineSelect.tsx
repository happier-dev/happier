import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { ValueFieldSelect, type ValueFieldSelectItem } from '@/components/ui/forms/ValueFieldSelect';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { readAuthoredSessionModelRef } from '@/sync/domains/teams/teamCredentialProviderModelSelection';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readWorkflowRunStepEngine, type WorkflowRunStepEngine } from '@/sync/domains/workflows/workflowRunStepEdits';
import { t } from '@/text';

/** Who runs a step, from the few the Run already holds: somebody else's Run never opens the reader's own Agents and models. */
export function WorkflowRunHeldEngineSelect(props: Readonly<{
    engines: readonly WorkflowRunStepEngine[];
    step: WorkflowStep;
    workflowRoles?: WorkflowEditorDraft['roles'];
    onSelect: (engine: WorkflowRunStepEngine) => void;
    testID: string;
}>): React.ReactElement {
    const presentEngine = useRoleEnginePresentation(undefined, { recorded: true });
    const present = React.useCallback((engine: WorkflowRunStepEngine, id: string): ValueFieldSelectItem => {
        if (engine.roleId !== undefined) return { id, title: findRoleDisplayName(engine.roleId, props.workflowRoles) ?? t('workflows.input.unavailable') };
        // The Workflow's own choice, which a step without one follows.
        if (engine.agentTarget == null) return { id, title: t('workflows.page.useWorkflowsValue') };
        const modelId = readAuthoredSessionModelRef(engine)?.modelId;
        const agentTargetKey = resolveBackendTargetKeyV2(engine.agentTarget);
        const shown = presentEngine({ agentTargetKey, ...(modelId === undefined ? {} : { modelId }) }, ICON_SIZE.sm);
        return { id, title: shown.label ?? formatAgentLikeIdForDisplay(agentTargetKey), icon: shown.icon };
    }, [presentEngine, props.workflowRoles]);
    const items = React.useMemo(() => props.engines.map((engine, index) => present(engine, String(index))), [present, props.engines]);
    const current = readWorkflowRunStepEngine(props.step.execution);
    const selected = props.engines.findIndex(engine => pluginJsonValuesEqual(engine, current));
    return <ValueFieldSelect testID={props.testID} label={t('workflows.run.stepIo.agent')} items={items} compact
        selectedId={selected < 0 ? null : String(selected)} placeholder={present(current, '').title}
        onSelect={id => { const engine = props.engines[Number(id)]; if (engine !== undefined) props.onSelect(engine); }} />;
}
