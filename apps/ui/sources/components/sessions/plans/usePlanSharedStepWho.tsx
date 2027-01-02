import * as React from 'react';
import { sessionSelectionToRoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { useRoleRailItems } from '@/components/roles/rail/useRoleRailItems';
import { t } from '@/text';

import type { PlanSharedStepAssignment } from './planSharedWorkflow';

export type PlanSharedStepWho = Readonly<{
    /** In full, beside "Who does it". */
    label: string | null;
    /** Under the step's name, where its mark already says which Agent it is. */
    brief: string | null;
    icon: React.ReactNode;
}>;

/** Names who does a step with the words and marks the roles and Agents have everywhere else. */
export function usePlanSharedStepWho(serverId: string | null | undefined) {
    const describeEngine = useRoleEnginePresentation(serverId);
    const roles = useRoleRailItems(undefined, serverId);
    return React.useCallback((who: PlanSharedStepAssignment, iconSize: number): PlanSharedStepWho => {
        const binding = who.participant ?? who.engine;
        if (binding) {
            const words = binding.kind === 'input' ? t('workflows.page.blocks.fromInput', { name: binding.name }) : t('session.planOutput.sharedSteps.setInWorkflow');
            return { label: words, brief: words, icon: null };
        }
        if (who.roleId) {
            const role = roles.find(({ roleId }) => roleId === who.roleId);
            return { label: role?.name ?? null, brief: role?.name ?? null, icon: role?.engineIcon };
        }
        const { label, choiceLabel, icon } = describeEngine(sessionSelectionToRoleEngineV1({ ...who, agentTarget: who.agentTarget ?? undefined }), iconSize);
        return { label, brief: choiceLabel, icon };
    }, [describeEngine, roles]);
}
