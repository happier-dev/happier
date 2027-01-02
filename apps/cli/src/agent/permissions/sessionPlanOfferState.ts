import type { SessionPlanOfferV1 } from '@happier-dev/protocol';
import { workflowBlockReferenceLabel } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';

import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';

import type { AgentState } from '@/api/types';

export function hasWaitingSessionPlanOffer(
  state: Pick<AgentState, 'waitingSessionPlanOfferV1'> | null | undefined,
  metadata: Parameters<typeof readAcpSessionModeIntentFromMetadata>[0] | null | undefined,
): boolean {
  const waiting = state?.waitingSessionPlanOfferV1;
  if (waiting?.offer.mode !== 'wait' || (waiting.offer.status !== 'waiting' && waiting.offer.status !== 'changed')) return false;
  if (!waiting.hold) return true;
  const mode = metadata ? readAcpSessionModeIntentFromMetadata(metadata) : null;
  return mode !== null && mode.modeId === waiting.hold.modeId && mode.updatedAt === waiting.hold.updatedAt;
}

export function formatSessionPlanOfferText(offer: SessionPlanOfferV1): string {
  const { plan } = offer;
  const statusText: Readonly<Record<SessionPlanOfferV1['status'], string>> = {
    continuing: 'The agent has begun work on this plan.',
    waiting: 'This plan is waiting for an answer.',
    changed: 'The person changed this plan.',
    started: 'The person started this plan.',
    replaced: 'This plan was replaced.',
    declined: 'This plan was declined.',
  };
  const workflowSteps = plan.sharedWorkflow && walkWorkflowBlocks(plan.sharedWorkflow.blocks, 'execution')
    .map(block => workflowBlockReferenceLabel(block).replace(/\s+/gu, ' '));
  return [
    plan.summary,
    ...(workflowSteps?.length ? [`Workflow steps: ${workflowSteps.join(' → ')}`] : []),
    ...plan.sections.map(section => [
      `## ${section.title}`, ...section.items.map(item => `- ${item}`),
    ].join('\n')),
    ...(plan.milestones?.length ? ['## Milestones\n' + plan.milestones.map(item =>
      `- ${item.title}${item.details ? `: ${item.details}` : ''}`).join('\n')] : []),
    ...(plan.risks?.length ? ['## Watch out\n' + plan.risks.map(risk => `- ${risk}`).join('\n')] : []),
    ...(plan.checks?.length ? ['## Checks\n' + plan.checks.map(check =>
      `- ${check.name}${check.measure ? `: ${check.measure}` : ''}`).join('\n')] : []),
    ...(plan.tasks?.length ? ['## Tasks\n' + plan.tasks.map(task => `- ${task.title}${task.details ? `: ${task.details}` : ''}`).join('\n')] : []),
    ...(offer.begunParts?.length ? ['## Already begun\n' + offer.begunParts.map(part => `- ${part.title}`).join('\n')] : []),
    statusText[offer.status],
  ].join('\n\n');
}
