import * as React from 'react';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowAcceptedSnapshotV1, WorkflowMaterializedLeafV1, WorkflowReplayAgentOverrideV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { resolveWorkflowStepSelectionV1, type WorkflowResolvedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { findMachineAgentForBackendTarget } from '@/agents/machineAgents/machineAgentCatalog';
import { projectMachineAgentForAuthoredSelection, projectMachineAgentForOwnModels } from '@/agents/machineAgents/machineAgentModel';
import { useMachineAgentsByMachine, type MachineAgentsSnapshot } from '@/agents/machineAgents/useMachineAgents';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';

/** Consume held availability for concrete new conversations; admission still owns unknown selections. */
export function useWorkflowRunAgentReadiness(params: Readonly<{
    definition?: WorkflowDefinitionV1;
    materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
    frozenChildren?: WorkflowAcceptedSnapshotV1['frozenChildren'];
    agentOverride?: WorkflowReplayAgentOverrideV1;
    machineId?: string | null;
    serverId?: string | null;
    enabled: boolean;
}>): string | null {
    const presented = useLayoutPresentationActive();
    const activeServer = useActiveServerSnapshot(!params.serverId);
    const serverId = params.serverId ?? activeServer.serverId;
    const { definition, materializedLeaves, frozenChildren, agentOverride } = params;
    const acceptedRepeat = materializedLeaves !== undefined;
    const { rootBlocks, startBlocksBySource } = React.useMemo(() => {
        const walkStartBlocks = (workflow: WorkflowDefinitionV1) => walkWorkflowBlocks(
            [...workflow.blocks, ...workflow.alwaysAtEnd ?? []], undefined, { excludeFailureOnly: true },
        );
        const rootBlocks = definition ? walkStartBlocks(definition) : undefined;
        const bySource = new Map<string, ReadonlySet<string>>();
        const visit = (sourceKey: string, blocks: ReturnType<typeof walkStartBlocks>) => {
            bySource.set(sourceKey, new Set(blocks.map(block => block.id)));
            for (const block of blocks) {
                if (block.kind !== 'workflow') continue;
                const child = frozenChildren?.[block.workflowRef];
                if (child && !bySource.has(block.workflowRef)) visit(block.workflowRef, walkStartBlocks(child));
            }
        };
        if (acceptedRepeat && rootBlocks) visit('$root', rootBlocks);
        return { rootBlocks, startBlocksBySource: bySource };
    }, [definition, acceptedRepeat, frozenChildren]);
    const selections = React.useMemo(() => {
        const candidates: readonly WorkflowResolvedStepSelectionV1[] = materializedLeaves !== undefined
            ? materializedLeaves.flatMap(leaf => {
                if (leaf.kind !== 'step') return [];
                const hasDefinition = leaf.sourceKey === '$root' ? definition !== undefined : frozenChildren?.[leaf.sourceKey] !== undefined;
                // Older accepted content can lack the called definition. Keep checking those leaves.
                if (rootBlocks && hasDefinition && !startBlocksBySource.get(leaf.sourceKey)?.has(leaf.blockId)) return [];
                if (agentOverride?.sourceKey !== leaf.sourceKey || agentOverride.blockId !== leaf.blockId) return [leaf.selection];
                const { sourceKey: _sourceKey, blockId: _blockId, ...step } = agentOverride;
                return [resolveWorkflowStepSelectionV1({ defaults: leaf.selection, step, purpose: 'authoring' }).selection];
            })
            : definition && rootBlocks ? rootBlocks.flatMap(block => block.kind === 'step'
                    ? [resolveWorkflowStepSelectionV1({ defaults: definition.defaults,
                        step: block.execution, purpose: 'authoring' }).selection] : []) : [];
        return candidates.filter(selection => selection.agentTarget
            && (selection.conversation === undefined || selection.conversation.kind === 'fresh'
                || selection.conversation.kind === 'shared_run'));
    }, [definition, materializedLeaves, frozenChildren, agentOverride, rootBlocks, startBlocksBySource]);
    const machineIds = React.useMemo(() => params.enabled && presented && params.machineId && selections.length > 0
        ? [params.machineId] : [], [params.enabled, params.machineId, presented, selections]);
    const selectCause = React.useCallback((snapshot: MachineAgentsSnapshot): string | null => {
        for (const selection of selections) {
            if (!selection.agentTarget) continue;
            const held = findMachineAgentForBackendTarget(snapshot.agents, selection.agentTarget);
            const projected = projectMachineAgentForAuthoredSelection(held, selection);
            // A step without a model starts on the Agent's own default model.
            const agent = projected && projectMachineAgentForOwnModels(projected);
            if (agent && (agent.state === 'needsSignIn' || agent.state === 'notInstalled' || agent.state === 'unsupported')) {
                return describeAgentReadinessCause({ title: agent.title, state: agent.state });
            }
        }
        return null;
    }, [selections]);
    // This is the same inventory Home reads. Mounting Start never refreshes or probes it.
    const causes = useMachineAgentsByMachine({ serverId, machineIds, load: false }, selectCause);
    return params.machineId ? causes.get(params.machineId) ?? null : null;
}
