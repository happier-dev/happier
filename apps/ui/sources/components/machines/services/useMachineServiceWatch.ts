import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { MachineServiceWatchResultV1Schema, MachineServicesDiscoveryResultV1Schema, type MachineServiceDiscoveryCandidateV1, type MachineServicesDiscoveryResultV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { MachineServiceWatchChoice } from './machineServicesPresentation';

const execute = createFrontDoorActionExecute();
const settle = (promise: Promise<ActionExecuteResult>, phase: string) => promise.catch((error: unknown): ActionExecuteResult => ({
  ok: false, ...normalizeActionExecutorThrownError(error, phase),
}));

export type MachineServiceDiscovery =
  | Readonly<{ kind: 'idle' | 'reading' }>
  | Readonly<{ kind: 'unavailable'; failure: ActionExecuteFailure }>
  | Readonly<{ kind: 'listed'; candidates: readonly MachineServiceDiscoveryCandidateV1[];
      failures: Extract<MachineServicesDiscoveryResultV1, { kind: 'snapshot' }>['failures'] }>;
export type MachineServiceWatchOutcome = Readonly<{ kind: 'approval' }> | Readonly<{ kind: 'failed'; count: number; failure: ActionExecuteFailure }>;

/**
 * Watch a service (lab `services/watch`): `machines.services.discovery` runs only when the person opens the picker,
 * then one `machines.services.watch` for the picked selection at the revisions they saw. A watched service is what
 * `Watched` lists (development purpose). Success says nothing of its own: the list Resource shows the new rows.
 */
export function useMachineServiceWatch({ serverId, machineId, active }: Readonly<{
  serverId: string; machineId: string; active: boolean;
}>) {
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(serverId);
  const [discoveryAttempt, retryDiscovery] = React.useReducer((attempt: number) => attempt + 1, 0);
  const scope = React.useMemo(() => active && lifetime ? { lifetime, serverId, machineId, discoveryAttempt } : null,
    [active, lifetime, serverId, machineId, discoveryAttempt]);
  const [observation, setObservation] = React.useState<Readonly<{
    scope: NonNullable<typeof scope>; discovery: MachineServiceDiscovery;
  }> | null>(null);
  const [pending, setPending] = React.useState(false);
  const [outcome, setOutcome] = React.useState<MachineServiceWatchOutcome | null>(null);
  React.useEffect(() => {
    if (!scope?.lifetime.isCurrent()) return;
    const controller = new AbortController();
    const retirement = scope.lifetime.onRetire(() => controller.abort());
    setOutcome(null);
    void settle(execute('machines.services.discovery', { serverId: scope.serverId, machineId: scope.machineId }, {
      serverId: scope.serverId, surface: 'ui', expectedAccountId: scope.lifetime.scope.accountId, signal: controller.signal,
    }), 'machines.services.discovery')
      .then((result) => {
        if (controller.signal.aborted) return;
        const parsed = result.ok ? MachineServicesDiscoveryResultV1Schema.safeParse(result.result) : null;
        const discovery: MachineServiceDiscovery = parsed?.success && parsed.data.kind === 'snapshot'
          ? { kind: 'listed', candidates: parsed.data.candidates, failures: parsed.data.failures }
          : { kind: 'unavailable', failure: !result.ok ? result : { ok: false,
              errorCode: parsed?.success && parsed.data.kind === 'unavailable' ? parsed.data.reason : 'action_invalid_output',
              error: parsed?.success && parsed.data.kind === 'unavailable' ? parsed.data.reason : 'action_invalid_output' } };
        setObservation({ scope, discovery });
      })
      .finally(() => retirement.dispose());
    return () => controller.abort();
  }, [scope]);
  const watch = React.useCallback(async (choices: readonly MachineServiceWatchChoice[]): Promise<boolean> => {
    if (pending || choices.length === 0 || !lifetime?.isCurrent()) return false;
    setPending(true);
    setOutcome(null);
    let failed = 0;
    let firstFailure: ActionExecuteFailure | undefined;
    const result = await settle(execute('machines.services.watch', {
      serverId, machineId, selection: choices.map(choice => ({ candidateId: choice.candidateId, expectedRevision: choice.revision })),
      lifecyclePurpose: 'development',
    }, { serverId, surface: 'ui', expectedAccountId: lifetime.scope.accountId }), 'machines.services.watch');
    const approval = result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success;
    const parsed = result.ok ? MachineServiceWatchResultV1Schema.safeParse(result.result) : null;
    const outcomes = parsed?.success && parsed.data.kind === 'selection'
      && parsed.data.outcomes.length === choices.length
      && parsed.data.outcomes.every((outcome, index) => outcome.candidateId === choices[index]!.candidateId)
      ? parsed.data.outcomes.map(outcome => outcome.result)
      : choices.map(() => parsed?.success && parsed.data.kind === 'unavailable' ? parsed.data : null);
    for (const outcome of approval ? [] : outcomes) {
      if (outcome?.kind === 'applied' || outcome?.kind === 'unchanged') continue;
      failed++;
      firstFailure ??= !result.ok ? result : { ok: false,
        errorCode: outcome?.kind === 'unavailable' ? outcome.reason
          : outcome?.kind === 'conflict' ? 'revision_conflict' : 'action_invalid_output',
        error: outcome?.kind === 'unavailable' ? outcome.reason
          : outcome?.kind === 'conflict' ? 'revision_conflict' : 'action_invalid_output' };
    }
    setPending(false);
    setOutcome(firstFailure ? { kind: 'failed', count: failed, failure: firstFailure } : approval ? { kind: 'approval' } : null);
    return failed === 0 && !approval;
  }, [pending, lifetime, serverId, machineId]);
  const discovery: MachineServiceDiscovery = observation?.scope === scope ? observation.discovery : { kind: scope ? 'reading' : 'idle' };
  return { discovery, retryDiscovery, watch, pending, outcome };
}
