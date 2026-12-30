import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { MachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

export type RealCliOutcome = Readonly<{
  agentId: string;
  status: 'passed' | 'failed' | 'no account' | 'not installed' | 'not supported';
  detail: string;
  route?: string | null;
}>;

/** What the Agent's reported state already settles; `null` means the check can start. */
export function readUnavailableStatus(state: MachineAgentExecutionStateV1): Exclude<RealCliOutcome['status'], 'passed' | 'failed'> | null {
  if (state === 'needsSignIn') return 'no account';
  if (state === 'unsupported') return 'not supported';
  return state === 'notInstalled' ? 'not installed' : null;
}

/**
 * Some Agents cannot report a missing sign-in up front. Only for those does a typed
 * sign-in refusal of the start or the first turn mean "no account"; after a reported sign-in it is a failure.
 */
export function isMissingAccount(state: MachineAgentExecutionStateV1, issue: Partial<Pick<SessionRuntimeIssueV1, 'source' | 'failureCause'>> | null | undefined): boolean {
  return state === 'unknown' && (issue?.source === 'auth_error'
    || issue?.failureCause?.phase === 'authentication'
    || issue?.failureCause?.failureReason === 'authentication_required');
}

/** Codex has several routes; only its app server is what the check stands for. */
export function assertCheckedRoute(agentId: string, route: string | null | undefined): void {
  if (agentId === 'codex' && route !== 'appServer') throw new Error(`Codex ran over ${route ?? 'a route that was not recorded'}, not its app server`);
}

/** Every chosen Agent must have run. `all` allows Agents this computer lacks and names them; one without any result is never green. */
export function summarizeRealCliOutcomes(outcomes: readonly RealCliOutcome[], chosen: readonly string[],
  options: Readonly<{ all?: boolean }> = {}): Readonly<{ ok: boolean; table: string }> {
  const count = (status: RealCliOutcome['status']) => outcomes.filter((outcome) => outcome.status === status).length;
  const width = Math.max(5, ...outcomes.map(({ agentId }) => agentId.length));
  const rows = [['Agent', 'Result', 'Detail'], ...outcomes.map(({ agentId, status, detail }) => [agentId, status, detail])]
    .map(([agent = '', status = '', detail = '']) => `${agent.padEnd(width)}  ${status.padEnd(13)}  ${detail.replaceAll(/\s+/gu, ' ').slice(0, 300)}`.trimEnd());
  const totals = (['passed', 'failed', 'no account', 'not installed', 'not supported'] as const).map((status) => `${count(status)} ${status}`).join(', ');
  const unavailable = outcomes.filter(({ status }) => status !== 'passed' && status !== 'failed');
  const notRun = chosen.filter((id) => !outcomes.some(({ agentId }) => agentId === id));
  const unchecked = [...unavailable.map(({ agentId, status }) => `${agentId} (${status})`), ...notRun.map((id) => `${id} (not run)`)];
  const checked = `Checked ${outcomes.length - unavailable.length} of ${outcomes.length + notRun.length}.${unchecked.length === 0 ? '' : ` NOT checked: ${unchecked.join(', ')}`}`;
  const ok = count('failed') === 0 && count('passed') > 0 && notRun.length === 0 && (options.all === true || unavailable.length === 0);
  return { ok, table: [...rows, totals, checked].join('\n') };
}

export async function writeRealCliOutcomes(testDir: string, journey: 'session' | 'run', outcomes: readonly RealCliOutcome[]): Promise<void> {
  const report = journey === 'run' ? outcomes.map((outcome) => outcome.route == null
    ? { ...outcome, route: null, detail: `${outcome.detail}, route not recorded` }
    : outcome) : outcomes;
  await writeFile(join(testDir, `${journey}-results.json`), JSON.stringify(report, null, 2) + '\n');
}
