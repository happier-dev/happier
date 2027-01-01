import * as React from 'react';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowAcceptedSnapshotV1, WorkflowMaterializedLeafV1, WorkflowReplayAgentOverrideV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { resolveWorkflowStepSelectionV1, type WorkflowResolvedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { readHeldMachineAgentTarget } from '@/agents/machineAgents/machineAgentInventoryStore';
import { projectMachineAgentForAuthoredSelection, projectMachineAgentForOwnModels } from '@/agents/machineAgents/machineAgentModel';
import { useMachineAgentsByMachine, type MachineAgentsSnapshot } from '@/agents/machineAgents/useMachineAgents';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { t } from '@/text';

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
        const bySource = new Map<string, ReadonlyMap<string, WorkflowBlock>>();
        const visit = (sourceKey: string, blocks: ReturnType<typeof walkStartBlocks>) => {
            bySource.set(sourceKey, new Map(blocks.map(block => [block.id, block])));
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
        const candidates: readonly Readonly<{ blockId: string; block?: WorkflowBlock; selection: WorkflowResolvedStepSelectionV1 }>[] = materializedLeaves !== undefined
            ? materializedLeaves.flatMap(leaf => {
                if (leaf.kind !== 'step') return [];
                const hasDefinition = leaf.sourceKey === '$root' ? definition !== undefined : frozenChildren?.[leaf.sourceKey] !== undefined;
                // Older accepted content can lack the called definition. Keep checking those leaves.
                const block = startBlocksBySource.get(leaf.sourceKey)?.get(leaf.blockId);
                if (rootBlocks && hasDefinition && !block) return [];
                const occurrence = { blockId: leaf.blockId, block };
                if (agentOverride?.sourceKey !== leaf.sourceKey || agentOverride.blockId !== leaf.blockId) {
                    return [{ ...occurrence, selection: leaf.selection }];
                }
                const { sourceKey: _sourceKey, blockId: _blockId, ...step } = agentOverride;
                return [{ ...occurrence, selection: resolveWorkflowStepSelectionV1({ defaults: leaf.selection, step, purpose: 'authoring' }).selection }];
            })
            : definition && rootBlocks ? rootBlocks.flatMap(block => block.kind === 'step'
                    ? [{ blockId: block.id, block, selection: resolveWorkflowStepSelectionV1({ defaults: definition.defaults,
                        step: block.execution, purpose: 'authoring' }).selection }] : []) : [];
        return candidates.filter(({ selection }) => selection.agentTarget
            && (selection.conversation === undefined || selection.conversation.kind === 'fresh'
                || selection.conversation.kind === 'shared_run'));
    }, [definition, materializedLeaves, frozenChildren, agentOverride, rootBlocks, startBlocksBySource]);
    const machineIds = React.useMemo(() => params.enabled && presented && params.machineId && selections.length > 0
        ? [params.machineId] : [], [params.enabled, params.machineId, presented, selections]);
    const selectCause = React.useCallback((snapshot: MachineAgentsSnapshot): string | null => {
        for (const { blockId, block, selection } of selections) {
            if (!selection.agentTarget) continue;
            const held = readHeldMachineAgentTarget(snapshot, selection.agentTarget);
            if (held.kind === 'missing') {
                const name = block ? workflowBlockCardName(block) : blockId;
                return `${name} · ${t('newSession.agentUnavailable')}`;
            }
            if (held.kind !== 'present') continue;
            const projected = projectMachineAgentForAuthoredSelection(held.agent, selection);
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
