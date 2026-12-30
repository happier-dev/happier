import * as React from 'react';
import {
  MachineServiceExecResultV1Schema,
  type MachineServiceExecInputV1,
} from '@happier-dev/protocol/actions/specs/machine/services';
import { tokenizeShellWords } from '@happier-dev/protocol/tools/shellWords';
import { MachineServiceCommandOutcomeV1Schema, type MachineServiceCommandOutcomeV1 } from '@happier-dev/protocol/local/services/serviceExecV1';

import {
  isActionOutcomeUnknownErrorCodeV1,
  type ActionExecuteFailure,
  type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useActionOperationStopControl } from '@/components/inbox/actionOperations/useActionOperationStopControl';
import { requestActionOperationStop, type ActionOperationStopTarget, type ActionOperationStopContext } from '@/components/inbox/actionOperations/requestActionOperationStop';
import { useScopedActionRun } from '@/components/machines/security/useScopedActionRun';
import { randomUUID } from '@/platform/randomUUID';
import { useIssuedMachineActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
  createFrontDoorActionExecute,
  type FrontDoorActionExecute,
} from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

/**
 * The running service at the generation the page shows. A prepared Deployment candidate is host-only: a public
 * invocation can't mint its admitted parent, so this composition never offers it.
 */
export type ServiceCommandTarget = Extract<MachineServiceExecInputV1['target'], { kind: 'current' }>;

export type ServiceCommandFinished = Readonly<{
  kind: 'finished';
  output: MachineServiceCommandOutcomeV1;
  durationMs: number;
  stopped?: true;
}>;

type IssuedServiceCommand = Readonly<{
  requestId: string;
  startedAt: number;
  lifetime: ServerAccountScopeLifetime;
}>;

export type ServiceCommandState =
  | Readonly<{ kind: 'idle' }>
  /** `previous` keeps the last output on screen while the next run goes, so the sheet never empties under the person. */
  | Readonly<{
      kind: 'running';
      previous: ServiceCommandFinished | null;
      requestId: string;
      issued?: IssuedServiceCommand;
      retained?: ServiceCommandFinished;
    }>
  | ServiceCommandFinished
  /** The command was dispatched but its exit never came back: it may have run, so it never reads as done. */
  | Readonly<{ kind: 'unknown'; issued?: IssuedServiceCommand }>
  | Readonly<{ kind: 'failed'; code: string; failure?: ActionExecuteFailure }>;

const defaultExecute = createFrontDoorActionExecute();
const serviceExecAction = 'machines.services.exec';
const confirmStop = (operation: ActionOperationStopTarget, context: ActionOperationStopContext) =>
  requestActionOperationStop(operation, { ...context, confirmed: true });

function projectServiceCommandOutcome(result: ActionExecuteResult, startedAt: number): Extract<ServiceCommandState, { kind: 'finished' | 'unknown' | 'failed' }> {
  if (!result.ok) {
    if (result.errorCode === 'cancelled') {
      const output = MachineServiceCommandOutcomeV1Schema.safeParse(result.details);
      if (output.success) return { kind: 'finished', stopped: true, output: output.data, durationMs: Date.now() - startedAt };
    }
    return isActionOutcomeUnknownErrorCodeV1(result.errorCode)
      ? { kind: 'unknown' }
      : { kind: 'failed', code: result.errorCode, failure: result };
  }
  const parsed = MachineServiceExecResultV1Schema.safeParse(result.result);
  if (!parsed.success) return { kind: 'failed', code: 'action_invalid_output' };
  if ('kind' in parsed.data) return { kind: 'unknown' };
  return { kind: 'finished', output: parsed.data, durationMs: Date.now() - startedAt };
}

/**
 * "Run a command" (P30 §463, shared by the Machine service page and the Environment service row): one
 * `machines.services.exec` per press, through the Action front door. The person's own press is the approval
 * (`confirmed`); an agent asking the same Action gets the transcript approval card instead. The command is literal
 * words (no shell): `null` from {@link parseServiceCommand} means it uses shell syntax the Action can't run.
 */
export function useServiceCommand(
  input: Readonly<{
    serverId: string;
    machineId: string;
    target: ServiceCommandTarget;
    /** The Action front door; tests build one over the real executor with only the Machine RPC substituted. */
    execute?: FrontDoorActionExecute;
  }>,
) {
  const execute = input.execute ?? defaultExecute;
  const {
    lifetime,
    run: runScoped,
    abort,
    inFlight,
  } = useScopedActionRun(input.serverId);
  const [state, setState] = React.useState<ServiceCommandState>({
    kind: 'idle',
  });
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const { serverId, machineId, target } = input;
  const targetKey = JSON.stringify(target);
  const { approvalPending, openApproval, requestApproval } = useActionApprovalContinuation({
    serverId,
    scopeKey: JSON.stringify([serverId, lifetime?.scope.accountId, machineId, targetKey]),
    onExecuted: () => {},
  });

  // A different service, generation or Account is a different command: nothing from the last one carries over.
  React.useEffect(
    () => () => {
      abort();
      setState({ kind: 'idle' });
    },
    [serverId, machineId, targetKey, lifetime, abort],
  );

  const issued = (state.kind === 'running' || state.kind === 'unknown') && state.issued?.lifetime === lifetime
    ? state.issued : undefined;
  const running = state.kind === 'running';
  const onSettled = React.useCallback((result: ActionExecuteResult, requestId: string) => {
    if (issued?.requestId !== requestId) return;
    const outcome = projectServiceCommandOutcome(result, issued.startedAt);
    if (running && outcome.kind === 'finished' && !('stdout' in outcome.output)) {
      // Only the originating reply carries incomplete output. Hold the retained exit in case that reply is lost.
      setState(current => current.kind === 'running' && current.issued?.requestId === requestId
        ? { ...current, retained: outcome } : current);
      return;
    }
    if (running) abort();
    setState(current => (current.kind === 'running' || current.kind === 'unknown') && current.issued?.requestId === requestId
      ? outcome : current);
  }, [abort, issued, running]);
  const operation = useIssuedMachineActionOperation({ requestId: issued?.requestId ?? null, machineId, actionId: serviceExecAction,
    lifetime, onSettled });
  const stop = useActionOperationStopControl(running ? operation : null, confirmStop);
  const canStop = running && (operation?.snapshot.state === 'running' || operation?.snapshot.state === 'accepted')
    && operation.snapshot.cancellation === 'supported';
  const stopping = stop.pending || stop.stopRequested;

  const run = React.useCallback(
    async (argv: readonly string[]) => {
      if (inFlight() || argv.length === 0) return;
      const actionInput: MachineServiceExecInputV1 = {
        serverId,
        machineId,
        argv: [...argv],
        target,
        mode: 'exec',
      };
      const requestId = randomUUID();
      const startedAt = Date.now();
      const previous = stateRef.current.kind === 'finished' ? stateRef.current : null;
      setState({ kind: 'running', requestId, previous });
      const result = await runScoped(
        serviceExecAction,
        actionInput,
        (signal, bound) =>
          execute.confirmed(serviceExecAction, actionInput, {
            surface: 'ui',
            serverId,
            expectedAccountId: bound.scope.accountId,
            actionRequestId: requestId,
            signal,
            onTransportIssued: () => {
              if (signal.aborted || !bound.isCurrent()) return;
              setState(current => current.kind === 'running' && current.requestId === requestId
                ? { ...current, issued: { requestId, startedAt, lifetime: bound } } : current);
            },
          }),
        requestApproval,
      );
      if (!result) return;
      const outcome = projectServiceCommandOutcome(result, startedAt);
      setState(current => {
        if (current.kind !== 'running' || current.requestId !== requestId) return current;
        if (outcome.kind === 'finished') return outcome;
        if (current.retained) return current.retained;
        return outcome.kind === 'unknown' && current.issued ? { ...outcome, issued: current.issued } : outcome;
      });
      // `target` is read through its key: callers pass a fresh object for the same service each render.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [execute, inFlight, machineId, requestApproval, runScoped, serverId, targetKey],
  );

  return { state, run, approvalPending, openApproval, stop, canStop, stopping };
}

/** The literal words the Action runs, or null when the text needs a shell (pipes, variables, wildcards). */
export function parseServiceCommand(text: string): readonly string[] | null {
  const words = tokenizeShellWords(text.trim());
  return words && words.length > 0 && words[0] !== '' ? words : null;
}
