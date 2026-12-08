import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionOperationFailureV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createScheduledMachineUpdatesRolloutWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/machineUpdatesV1';
import type { WorkflowFailurePolicy } from '@happier-dev/protocol/workflows/workflowV1';

import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import {
  resumeActionExecutionResult,
  type ActionApprovalContinuation,
} from '@/components/approvals/actionApprovalContinuation';
import { useInStepActionConfirmation } from '@/components/approvals/useInStepActionConfirmation';
import { randomUUID } from '@/platform/randomUUID';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';

import {
  planMachineUpdates,
  rolloutMachineUpdates,
  type MachineUpdatesScope,
} from '../security/machineUpdatesActions';
import {
  readMachineUpdatePackages,
  type MachineUpdatePackage,
} from '../security/useMachineUpdatesReview';
import { useScopedActionRun } from '../security/useScopedActionRun';
import {
  buildFleetRolloutInput,
  type FleetMachine,
  type FleetPlannedTarget,
} from './machineFleetUpdates';

type Failure = Extract<ActionExecuteResult, { ok: false }>;

export type FleetReviewedTarget = FleetPlannedTarget &
  Readonly<{ packages: readonly MachineUpdatePackage[] }>;

/**
 * The fleet rollout's lifecycle: each Machine prepares its exact plan (`machines.setup.plan`, effects) one after
 * another, the person reviews them together, then one `machines.setup.updates.rollout` installs them, or a saved
 * Workflow runs the same reviewed input later. The accepted operation's own lifecycle is the progress.
 */
export type FleetRollout =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      kind: 'preparing';
      scope: MachineUpdatesScope;
      machine: string;
      approval: ActionApprovalContinuation | null;
    }>
  | Readonly<{
      kind: 'review';
      scope: MachineUpdatesScope;
      targets: readonly FleetReviewedTarget[];
      nothing: readonly string[];
    }>
  | Readonly<{
      kind: 'starting';
      scope: MachineUpdatesScope;
      targets: readonly FleetReviewedTarget[];
      approval: ActionApprovalContinuation | null;
      later: boolean;
    }>
  | Readonly<{ kind: 'rolling'; operationId: string; machineId: string; count: number }>
  | Readonly<{
      kind: 'settled';
      operationId: string;
      count: number;
      state: 'succeeded' | 'failed' | 'cancelled';
      failure?: ActionOperationFailureV1;
    }>
  | Readonly<{ kind: 'failed'; failure: Failure | WorkflowActionError; machine: string | null }>;

const invalidOutput = (error: string): Failure => ({
  ok: false,
  errorCode: 'action_invalid_output',
  error,
});

const FLEET_ROLLOUT_PREPARE_CONCURRENCY = 4;

export function useMachineFleetRollout(
  input: Readonly<{ serverId: string; onSettled: () => void }>,
) {
  const { lifetime, run, runBatch, abort, inFlight } = useScopedActionRun(input.serverId);
  const { confirm, answer, pending } = useInStepActionConfirmation();
  const [state, setState] = React.useState<FleetRollout>({ kind: 'idle' });
  const cancelled = React.useRef(false);

  React.useEffect(
    () => () => {
      abort();
      setState({ kind: 'idle' });
    },
    [input.serverId, lifetime, abort],
  );

  const prepare = React.useCallback(
    async (scope: MachineUpdatesScope, machines: readonly FleetMachine[]) => {
      if (inFlight() || !lifetime || machines.length === 0) return;
      cancelled.current = false;
      const homeId = lifetime.scope.serverId;
      setState({
        kind: 'preparing',
        scope,
        machine: machines[0]!.name,
        approval: null,
      });

      type PreparedOutcome =
        | Readonly<{ kind: 'target'; target: FleetReviewedTarget }>
        | Readonly<{ kind: 'nothing'; name: string }>
        | Readonly<{ kind: 'failed'; failure: Failure; machine: string }>;

      const failureRef: { current: Readonly<{ failure: Failure; machine: string }> | null } = { current: null };
      const batchOutcome = await runBatch(async (controller, bound) => {
        const outcomes = new Array<PreparedOutcome | undefined>(machines.length);
        let nextIndex = 0;

        const worker = async () => {
          while (!controller.signal.aborted && !cancelled.current) {
            const index = nextIndex++;
            if (index >= machines.length) return;
            const machine = machines[index]!;
            const target = {
              serverId: input.serverId,
              homeId,
              machineId: machine.machineId,
            };
            const actionInput = {
              homeId,
              machineId: machine.machineId,
              updates: { scope },
              mode: 'effects' as const,
            };
            let result: ActionExecuteResult;
            try {
              result = await resumeActionExecutionResult({
                result: await planMachineUpdates(target, scope, 'effects', {
                  expectedAccountId: bound.scope.accountId,
                  signal: controller.signal,
                }),
                actionId: 'machines.setup.plan',
                actionInput,
                scope: bound.scope,
                signal: controller.signal,
                onApprovalPending: (approval) => {
                  if (!controller.signal.aborted && !cancelled.current) {
                    setState({
                      kind: 'preparing',
                      scope,
                      machine: machine.name,
                      approval,
                    });
                  }
                },
              });
            } catch (error: unknown) {
              if (controller.signal.aborted || cancelled.current) return;
              result = { ok: false, ...normalizeActionExecutorThrownError(error, 'machines.setup.plan') };
            }
            if (controller.signal.aborted || cancelled.current) return;
            if (!result.ok) {
              outcomes[index] = { kind: 'failed', failure: result, machine: machine.name };
              if (!failureRef.current) {
                failureRef.current = { failure: result, machine: machine.name };
                controller.abort();
              }
              return;
            }
            const parsed = ManagedMachineActionOutputSchemasV1[
              'machines.setup.plan'
            ].safeParse(result.result);
            const updates =
              parsed.success && 'updates' in parsed.data
                ? parsed.data.updates
                : undefined;
            if (!updates) {
              const failure = invalidOutput('machines.setup.plan');
              outcomes[index] = { kind: 'failed', failure, machine: machine.name };
              if (!failureRef.current) {
                failureRef.current = { failure, machine: machine.name };
                controller.abort();
              }
              return;
            }
            const packages = updates.plan
              ? readMachineUpdatePackages(updates.plan)
              : [];
            outcomes[index] = updates.plan && packages.length > 0
              ? { kind: 'target', target: { machine, scope, plan: updates.plan, packages } }
              : { kind: 'nothing', name: machine.name };
          }
        };

        const workerCount = Math.min(FLEET_ROLLOUT_PREPARE_CONCURRENCY, machines.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        return outcomes;
      });

      if (cancelled.current) return;
      if (failureRef.current) {
        setState({
          kind: 'failed',
          failure: failureRef.current.failure,
          machine: failureRef.current.machine,
        });
        return;
      }
      if (!batchOutcome) return;
      const targets: FleetReviewedTarget[] = [];
      const nothing: string[] = [];
      for (const outcome of batchOutcome) {
        if (!outcome) continue;
        if (outcome.kind === 'failed') {
          setState({ kind: 'failed', failure: outcome.failure, machine: outcome.machine });
          return;
        }
        if (outcome.kind === 'target') targets.push(outcome.target);
        else nothing.push(outcome.name);
      }
      setState({ kind: 'review', scope, targets, nothing });
    },
    [inFlight, input.serverId, lifetime, runBatch],
  );

  const start = React.useCallback(
    async (
      options: Readonly<{
        others: readonly FleetMachine[];
        failurePolicy: WorkflowFailurePolicy;
        restartIfNeeded: boolean;
        later: boolean;
        title: string;
      }>,
    ) => {
      // The Machine's carried review is on this step: the same press answers it.
      if (pending) {
        answer(true);
        return;
      }
      if (
        inFlight() ||
        state.kind !== 'review' ||
        state.targets.length === 0 ||
        !lifetime
      )
        return;
      const { scope, targets } = state;
      const rollout = buildFleetRolloutInput({
        homeId: lifetime.scope.serverId,
        targets,
        others: options.others,
        failurePolicy: options.failurePolicy,
        restartIfNeeded: options.restartIfNeeded,
      });
      setState({
        kind: 'starting',
        scope,
        targets,
        approval: null,
        later: options.later,
      });
      if (options.later) {
        // Later is a saved Workflow carrying this reviewed input; its page sets when it runs.
        try {
          const created = await createWorkflowDefinition({
            definitionId: randomUUID(),
            accountLifetime: lifetime,
            definition: createScheduledMachineUpdatesRolloutWorkflowV1(rollout),
            metadata: { title: options.title },
          });
          setState({ kind: 'idle' });
          return created.definitionId;
        } catch (error) {
          setState({
            kind: 'failed',
            machine: null,
            failure: error instanceof WorkflowActionError ? error : {
              ok: false,
              errorCode: 'workflow_definition_create_failed',
              error: error instanceof Error ? error.message : String(error),
            },
          });
          return null;
        }
      }
      const result = await run(
        'machines.setup.updates.rollout',
        rollout,
        (signal, bound) =>
          rolloutMachineUpdates(
            input.serverId,
            rollout,
            { expectedAccountId: bound.scope.accountId, signal },
            confirm,
          ),
        (approval) =>
          setState({
            kind: 'starting',
            scope,
            targets,
            approval,
            later: false,
          }),
      );
      if (!result) return null;
      if (!result.ok) {
        setState({ kind: 'failed', failure: result, machine: null });
        return null;
      }
      const parsed = ManagedMachineActionOutputSchemasV1[
        'machines.setup.updates.rollout'
      ].safeParse(result.result);
      setState(
        parsed.success
          ? {
              kind: 'rolling',
              operationId: parsed.data.operationId,
              machineId: rollout.machineId,
              count: targets.length,
            }
          : {
              kind: 'failed',
              failure: invalidOutput('machines.setup.updates.rollout'),
              machine: null,
            },
      );
      return null;
    },
    [answer, confirm, inFlight, input.serverId, lifetime, pending, run, state],
  );

  const operation = useActionOperation({
    serverId: state.kind === 'rolling' ? input.serverId : null,
    operationId: state.kind === 'rolling' ? state.operationId : '',
  }, { machineId: state.kind === 'rolling' ? state.machineId : '', actionId: 'machines.setup.updates.rollout', lifetime });
  const operationState = operation?.snapshot.state ?? null;
  const operationFailure = operation?.snapshot.error;
  const { onSettled } = input;
  React.useEffect(() => {
    if (
      state.kind !== 'rolling' ||
      !operationState ||
      !isActionOperationTerminal(operationState)
    )
      return;
    setState({
      kind: 'settled',
      operationId: state.operationId,
      count: state.count,
      failure: operationFailure,
      state:
        operationState === 'succeeded'
          ? 'succeeded'
          : operationState === 'cancelled'
            ? 'cancelled'
            : 'failed',
    });
    onSettled();
  }, [onSettled, operationFailure, operationState, state]);

  const cancel = React.useCallback(() => {
    cancelled.current = true;
    answer(false);
    abort();
    setState({ kind: 'idle' });
  }, [abort, answer]);

  return {
    rollout: state,
    confirmation: state.kind === 'starting' ? pending : null,
    prepare,
    start,
    cancel,
  };
}
