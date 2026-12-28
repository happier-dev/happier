import * as React from 'react';
import { buildBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createPersonalSessionModelSelection, projectSessionModelRefToExecutionModelSelection, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { ReviewReviewerChangeV1Schema, type ReviewEngineReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { roleEngineModelFieldsV1, roleEngineToSessionSelectionV1, sessionSelectionToRoleEngineV1, type RoleEngineSessionSelectionV1, type RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { describeRoleEngineChoice } from '@/components/roles/catalog/useRoleEnginePresentation';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { applyExecutionRunChildSelection } from '@/components/sessions/runs/launcher/executionRunChildChoice';
import { useRunAnsweringEngine } from '@/components/sessions/runs/useRunAnsweringEngine';
import { useProviderConnectionModelName } from '@/providers/hooks/useProviderConnectionModelName';
import { t } from '@/text';
import type { ReviewNewRoundReviewer } from './ReviewNewRoundDialog';

/** The engine a reviewer runs on today, as the picker opens on it; undefined when no Agent stands behind it. */
export function readReviewerRoleEngine(target: unknown, model?: Parameters<typeof roleEngineModelFieldsV1>[0] | string, effort?: string | null): RoleEngineV1 | undefined {
    const key = typeof target === 'string'
        ? readBackendTargetKeyV2(target) ?? readBackendTargetKeyV2({ kind: 'backend', backendId: target }) : readBackendTargetKeyV2(target);
    return key ? { agentTargetKey: key, ...(typeof model === 'string' ? { modelId: model } : roleEngineModelFieldsV1(model)), ...(effort ? { effort } : {}) } : undefined;
}

/** Keep a retained model's source when opening its next-round picker. */
export function readReviewerSessionModelSelection(selection: Pick<ReviewEngineReviewerSelectionV1, 'modelSelection' | 'teamCredentialModel'> | undefined): SessionModelSelection | undefined {
    if (selection?.teamCredentialModel) {
        const { kind: _kind, ...resource } = selection.teamCredentialModel;
        return { v: 2, updatedAt: 0, ref: { source: 'team_resource', ...resource } };
    }
    return selection?.modelSelection ? createPersonalSessionModelSelection(selection.modelSelection, 0) : undefined;
}

/** The picker's choice as the reviewer the next round starts, through the start form's own model and account rules. */
export function readChangedReviewer(selection: RoleEngineSessionSelectionV1): ReviewEngineReviewerSelectionV1 | null {
    const { agentTarget, sessionConfigOptionOverrides } = selection;
    if (!agentTarget) return null;
    const ref = readAuthoredSessionModelSelection(selection)?.ref;
    const model = ref ? projectSessionModelRefToExecutionModelSelection(ref) : null;
    // The shared picker also reports the account it chose for the model.
    const accounts = 'connectedServices' in selection && selection.connectedServices ? { connectedServices: selection.connectedServices } : {};
    const parsed = ReviewReviewerChangeV1Schema.safeParse({ kind: 'engine', runnerAgentTarget: agentTarget,
        engineId: resolveBundledAgentIdFromContributionIdentity(agentTarget.identity) ?? buildBackendTargetKeyV2(agentTarget),
        ...applyExecutionRunChildSelection(accounts, !model ? 'agentDefault'
            : model.teamCredentialModel ? { teamCredentialModel: model.teamCredentialModel } : model.modelSelection),
        ...(model?.modelSelection ? accounts : {}),
        ...(sessionConfigOptionOverrides ? { sessionConfigOptionOverrides } : {}) });
    return parsed.success ? parsed.data : null;
}

/** A reviewer's model and effort by name, from the same catalogs the first start and the picker read. */
function ReviewerEngineChip(props: Readonly<{ reviewerId: string; reviewerLabel: string; engine: RoleEngineV1 | undefined; changed: boolean;
    selection: RoleEngineSessionSelectionV1; onChangeSelection: (selection: RoleEngineSessionSelectionV1) => void;
    serverId: string; machineId: string | null; directory?: string | null }>) {
    const { engine, serverId, machineId, directory } = props;
    const connectionId = engine?.providerConnectionId ?? null;
    const native = useRunAnsweringEngine({ backendTarget: engine?.agentTargetKey, modelId: connectionId ? null : engine?.modelId,
        serverId, machineId, cwd: directory }).engine;
    const provided = useProviderConnectionModelName({ connectionId, modelId: engine?.modelId, machineId, serverId });
    const recorded = engine?.modelId ? describeRoleEngineChoice(null, engine) : null;
    // The row names the Agent; its chip says the model, or only offers another one when the round doesn't know it.
    const label = recorded ? joinHappierFacts(...[native?.label ?? provided ?? recorded.model, recorded.effort].filter((part): part is string => Boolean(part)))
        : t(props.changed ? 'settingsAgents.defaultModelTitle' : 'reviewWalkthrough.detail.chooseAnotherModel');
    return <RoleEngineField presentation="chip" testID={`review-new-round:reviewer:${props.reviewerId}:engine`}
        selection={props.selection} label={label} accessibleLabel={joinHappierFacts(props.reviewerLabel, label)}
        serverId={serverId} machineId={machineId} directory={directory} onChangeSelection={props.onChangeSelection} />;
}

/** Another Agent or model per reviewer of the next round; a reviewer nobody changed keeps its own. */
export function useReviewerEngineChanges(input: Readonly<{ serverId: string; machineId: string | null; directory?: string | null }>) {
    const { serverId, machineId, directory } = input;
    const [selections, setSelections] = React.useState<ReadonlyMap<string, RoleEngineSessionSelectionV1>>(() => new Map());
    const changed = React.useMemo(() => new Map([...selections].flatMap(([id, selection]) => {
        const reviewer = readChangedReviewer(selection);
        return reviewer ? [[id, reviewer] as const] : [];
    })), [selections]);
    /** The reviewer's row with its Agent and model on it: as recorded, or as chosen here. */
    const present = (row: ReviewNewRoundReviewer, current: RoleEngineV1 | undefined,
        modelSelection?: SessionModelSelection | null): ReviewNewRoundReviewer => {
        const selection = changed.has(row.id) ? selections.get(row.id) : undefined;
        const engine = selection ? sessionSelectionToRoleEngineV1(selection) : current;
        const target = selection?.agentTarget;
        const agentId = target ? resolveBundledAgentIdFromContributionIdentity(target.identity) : null;
        const label = target ? resolveAgentCatalogTitle(agentId ?? target.identity.localId) : row.label;
        return { ...row, label,
            ...(target ? { continuity: 'fresh' as const, costConsent: undefined,
                mark: agentId ? <ExecutionRunAgentMark size={18} agentId={agentId} /> : null } : {}),
            engine: <ReviewerEngineChip reviewerId={row.id} reviewerLabel={label} engine={engine} changed={selection !== undefined}
                selection={selection ?? { ...roleEngineToSessionSelectionV1(engine), ...(modelSelection ? { modelSelection } : {}) }}
                serverId={serverId} machineId={machineId} directory={directory}
                onChangeSelection={next => setSelections(previous => new Map(previous).set(row.id, next))} /> };
    };
    return { changed, present };
}
