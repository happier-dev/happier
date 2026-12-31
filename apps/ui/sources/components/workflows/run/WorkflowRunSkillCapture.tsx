import * as React from 'react';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowDefinitionV1, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowPromptLabelsV1, workflowStepPromptLabel } from '@happier-dev/protocol/workflows/workflowStepLabel';

import type { OpenSkillFromWork } from '@/components/settings/skills/add/openSkillFromFinishedWork';
import { SkillFromWorkPanel } from '@/components/settings/skills/add/SkillFromWorkPanel';
import type { PopoverAnchor } from '@/components/ui/popover';
import { t } from '@/text';

/** Save as skill in a finished Run's ⋯: what its steps were asked, as the Run started with them. */
export function WorkflowRunSkillCapture({ definition, ...panel }: Readonly<{
    definition: WorkflowDefinitionV1 | null;
    title: string;
    open: boolean;
    anchor?: PopoverAnchor;
    onClose: () => void;
    openSkill: OpenSkillFromWork;
}>) {
    const steps = React.useMemo(() => new Map(definition === null ? [] : walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
        .filter((block): block is WorkflowStep => block.kind === 'step' && block.document.text.trim() !== '')
        .map(block => [block.id, block])), [definition]);
    const words = (step: WorkflowStep) => projectWorkflowPromptLabelsV1(step.document);
    const items = [...steps.values()].map(step => {
        const name = step.name?.trim();
        return { id: step.id, title: name || workflowStepPromptLabel(step) || step.id, ...(name ? { detail: words(step) } : {}) };
    });
    return <SkillFromWorkPanel {...panel} groups={[{ id: 'steps', items }]} choose={t('crews.skill.chooseSteps')} textOf={id => {
        const step = steps.get(id);
        return step ? words(step) : '';
    }} />;
}
