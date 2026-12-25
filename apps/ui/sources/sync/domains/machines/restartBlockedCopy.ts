import { readMachineRestartBlockedReasonsV1, type MachineRebootResultV1 } from '@happier-dev/protocol/actions/specs/machine/reboot';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

const BLOCKED_KEYS = {
  session: 'machineDetailPage.security.blocked.session',
  finite: 'machineDetailPage.security.blocked.finite',
  terminal: 'machineDetailPage.security.blocked.terminal',
  service: 'machineDetailPage.security.blocked.service',
  transfer: 'machineDetailPage.security.blocked.transfer',
  handoff: 'machineDetailPage.security.blocked.handoff',
  sync: 'machineDetailPage.security.blocked.sync',
  setup: 'machineDetailPage.security.blocked.setup',
  input: 'machineDetailPage.security.blocked.input',
  execution_run: 'machineDetailPage.security.blocked.executionRun',
  workflow_run: 'machineDetailPage.security.blocked.workflowRun',
  agents: 'machineDetailPage.security.blocked.agents',
  attention: 'machineDetailPage.security.blocked.attention',
  coverage_unknown: 'machineDetailPage.security.blocked.coverageUnknown',
} as const;

/** What is still in progress on a Machine that would not restart. */
export function describeMachineRestartBlocked(reasons: Extract<MachineRebootResultV1, { kind: 'blocked' }>['reasons']): string {
  return t('machineDetailPage.security.restartBlockedReason', {
    reasons: joinList(reasons.map((reason) => t(BLOCKED_KEYS[reason]))),
  });
}

/** The same words for a restart that failed in a Workflow Run, in Activity or behind an approval. */
export function describeMachineRestartBlockedFailure(errorCode: unknown, details: unknown): string | null {
  const reasons = readMachineRestartBlockedReasonsV1(errorCode, details);
  return reasons ? describeMachineRestartBlocked(reasons) : null;
}
