import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { useApprovalWorkflowRunRow } from '@/components/approvals/useApprovalWorkflowRunRow';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useOpenedWorkflowRunDetail } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

/** The trigger the lead answers through here: undefined until it has been read, null when it can't be told. */
export type LeadTrigger = string | null | undefined;

function runIdOf(row: DecisionHistoryRow): string | null {
    return row.answeredBy?.kind === 'automation' ? row.answeredBy.workflowRunId ?? null : null;
}

export function isLeadAnswer(row: DecisionHistoryRow, leadTrigger: LeadTrigger): boolean {
    return Boolean(leadTrigger) && row.answeredThrough?.triggerId === leadTrigger;
}

/** Who an automatic answer came from: the person's lead, or the Workflow that gave it. Null while that is being read. */
export function useAutomationAnswererName(row: DecisionHistoryRow, leadTrigger: LeadTrigger): string | null {
    const lead = isLeadAnswer(row, leadTrigger);
    const automatic = row.answeredBy?.kind === 'automation' && leadTrigger !== undefined;
    // The lead's own Run carries its rule's Workflow title, which must not stand for the lead while that can't be told.
    const unknown = leadTrigger === null && row.answeredThrough !== undefined;
    const run = useApprovalWorkflowRunRow(automatic && !lead && !unknown ? runIdOf(row) : null, row.source.scope.serverId);
    if (!automatic) return null;
    if (unknown) return t('message.provenanceWorkflow');
    if (lead) return t('inbox.work.lead.yourLead');
    const name = resolveWorkflowRunDisplayName(run.row?.metadata);
    return name.kind === 'name' ? name.value : run.resolving ? null : t('message.provenanceWorkflow');
}

const ignoreFailure = () => undefined;

/** The Agent the lead's own accepted Run answered with, which a later change of the rule leaves as it was. */
export function useAnsweringAgentName(row: DecisionHistoryRow, leadTrigger: LeadTrigger): string | null {
    const runId = isLeadAnswer(row, leadTrigger) ? runIdOf(row) : null;
    const lifetime = useActiveServerAccountScopeLifetime(runId !== null);
    const detail = useOpenedWorkflowRunDetail(runId, lifetime && areServerAccountScopesEqual(lifetime.scope, row.source.scope) ? lifetime : null,
        { attempt: 0, reportFailure: ignoreFailure });
    // Every accepted leaf carries an Agent; only an Agent step runs it.
    const agentTarget = detail?.acceptedContext.materializedLeaves.find(leaf => leaf.kind === 'step')?.selection.agentTarget;
    const presentEngine = useRoleEnginePresentation(row.source.scope.serverId, { recorded: true });
    return agentTarget ? presentEngine({ agentTargetKey: buildBackendTargetKeyV2(agentTarget) }).label : null;
}
