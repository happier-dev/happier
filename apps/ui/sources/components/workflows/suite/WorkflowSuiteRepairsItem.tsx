import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';

import { useSessionAuthoringEngineSummary } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { Item } from '@/components/ui/lists/Item';
import { workflowDefaultsChooseAgent } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteRepairAgentPlace } from '@/sync/domains/workflows/workflowSuiteRepairAgent';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';

const readDefaults = (draft: WorkflowEditorDraft) => draft.defaults;
const readRoles = (draft: WorkflowEditorDraft) => draft.roles;

/** "Look for repairs" on the suite's page: whether it does, and which Agent then looks. */
export function WorkflowSuiteRepairsItem(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    onPress: () => void;
    testID: string;
}>): React.ReactElement {
    const place = useWorkflowEditorSelector(props.draftStore, readSuiteRepairAgentPlace);
    const defaults = useWorkflowEditorSelector(props.draftStore, readDefaults);
    const roles = useWorkflowEditorSelector(props.draftStore, readRoles);
    const values = React.useMemo(() => resolveWorkflowStepSelectionV1({ defaults, purpose: 'authoring' }).selection, [defaults]);
    const agent = useSessionAuthoringEngineSummary({ values, engine: readWorkflowEngineChoiceV1(defaults), workflowRoles: roles,
        ...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts }) });
    const detail = place === null ? t('common.off') : joinHappierFacts(t('common.on'), workflowDefaultsChooseAgent(defaults) ? agent
        : t(place === 'whoRunsIt' ? 'workflowSuites.settings.repairAgentStep' : 'workflowSuites.settings.repairAgentTest'));
    return <Item testID={props.testID} title={t('workflowSuites.settings.repair')} detail={detail} onPress={props.onPress} />;
}
