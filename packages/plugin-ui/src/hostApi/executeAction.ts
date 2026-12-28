import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type {
  PluginUiActionExecutionOptions,
  PluginUiActionInputFor,
  PluginUiActionReference,
  PluginUiActionResultFor,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';

import {
  projectPluginActionRejectionV1,
  type PluginActionExecution,
} from '../actionSettlement/index.js';
import { useHappierUiLocalization } from '../environment/context.js';
import { usePluginHostApi } from './context.js';
import { useSurfaceContext } from '../components/PluginUiProvider.js';

/**
 * Compatibility names for established plugin-ui consumers. The SDK owns the
 * action-reference/input/result mapping; this package only consumes it.
 */
export type { JsonValue as PluginActionInput } from '@happier-dev/plugin-sdk';
export type {
  PluginUiActionInputFor as PluginActionInputFor,
  PluginUiActionReference as PluginActionReference,
  PluginUiActionResultFor as PluginActionResultFor,
} from '@happier-dev/plugin-sdk/ui';

export {
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  projectPluginActionRejectionV1,
  type PluginActionExecution,
} from '../actionSettlement/index.js';

type PluginUiActionExecutionWithOptionalInput = (
  action: PluginUiActionReference,
  input?: JsonValue,
  options?: PluginUiActionExecutionOptions,
) => Promise<JsonValue>;

function actionIdentityKey(action: PluginUiActionReference): string {
  return typeof action === 'string'
    ? `local:${action}`
    : `qualified:${action.pluginId.length}:${action.pluginId}:${action.localId}`;
}

function settledFromResult<Result>(result: Result): PluginActionExecution<Result> {
  return { status: 'success', result };
}

export type PluginActionExecutionController<Result, Input = JsonValue> = Readonly<{
  /** The current execution state for the bound action. */
  execution: PluginActionExecution<Result>;
  /** The mounted host's pending approval while this hook has work in flight. The host retains all decision/result custody. */
  pendingApproval: NonNullable<SurfaceContext['pendingApproval']> | null;
  /**
   * Run the bound action. `input` overrides the bound input for this run, which
   * is what a form surface needs — the values only exist at press time.
   *
   * Resolves with the settled execution rather than throwing, so a caller reads
   * one typed outcome instead of writing a second try/catch beside this state.
   * A call made while one is already in flight is ignored and resolves with the
   * pending state: this hook owns the action's identity, so a second dispatch
   * would be the same mutation running twice. A replacement waits for an
   * explicitly cancelled predecessor to settle before dispatching.
   */
  execute: (
    input?: Input,
    options?: PluginUiActionExecutionOptions,
  ) => Promise<PluginActionExecution<Result>>;
  /** Return to `idle`, e.g. after the author has shown the outcome. */
  reset: () => void;
}>;

/**
 * Execute one contributed or host action and observe its typed lifecycle
 * (§3.9).
 *
 * It passes the author's reference and input to `PluginUiHostApi.executeAction`
 * untouched. Parsing action identity, evaluating policy and stamping the
 * execution surface belong to the canonical host dispatcher (§3.5); a second
 * interpretation here would be the split-brain that owner exists to prevent.
 *
 * It is exported under §3.9's hook rule because it owns caller-visible async
 * state — pending, success, typed failure and outcome-unknown, plus the
 * in-flight guard and unmount safety — that every caller would otherwise
 * rewrite.
 */
export function useExecutePluginAction<TAction extends PluginUiActionReference>(
  action: TAction,
  input?: NoInfer<PluginUiActionInputFor<NoInfer<TAction>>>,
): PluginActionExecutionController<
  PluginUiActionResultFor<NoInfer<TAction>>,
  PluginUiActionInputFor<NoInfer<TAction>>
>;
export function useExecutePluginAction(
  action: PluginUiActionReference,
  input?: JsonValue,
): PluginActionExecutionController<JsonValue, JsonValue> {
  const hostApi = usePluginHostApi();
  const surface = useSurfaceContext();
  const { translate } = useHappierUiLocalization();
  const translateRef = useRef(translate);
  translateRef.current = translate;
  const actionKey = actionIdentityKey(action);
  const bindingToken = useMemo(() => ({}), [actionKey, hostApi]);
  const [executionRecord, setExecutionRecord] = useState<Readonly<{
    token: object;
    execution: PluginActionExecution<JsonValue>;
  }>>({ token: bindingToken, execution: { status: 'idle' } });
  const execution = executionRecord.token === bindingToken
    ? executionRecord.execution
    : { status: 'idle' } as const;
  // The guard is a ref rather than the rendered state: React has not committed
  // `pending` yet when a second press arrives in the same tick, so a state-only
  // guard dispatches the action twice (the same defect the shared pressable
  // owner fixes for presses).
  const pendingRef = useRef<Readonly<{
    token: object;
    signal: AbortSignal | undefined;
    settled: Promise<void>;
  }> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    // StrictMode probes setup → cleanup → setup. Re-arm the settlement guard
    // on each setup so an active mounted hook can publish its outcome.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const execute = useCallback(async (
    overrideInput?: JsonValue,
    options?: PluginUiActionExecutionOptions,
  ): Promise<PluginActionExecution<JsonValue>> => {
    while (pendingRef.current?.token === bindingToken) {
      const previous = pendingRef.current;
      if (!previous.signal?.aborted) return { status: 'pending' };
      // Cancellation may settle asynchronously at the host boundary. The
      // successor consumes that settlement instead of mistaking it for a
      // duplicate live operation. Re-check the slot after another waiter wakes.
      await previous.settled;
    }
    let finish!: () => void;
    const pending = { token: bindingToken, signal: options?.signal,
      settled: new Promise<void>((resolve) => { finish = resolve; }) };
    pendingRef.current = pending;
    setExecutionRecord({ token: bindingToken, execution: { status: 'pending' } });

    let settled: PluginActionExecution<JsonValue>;
    let requestId: string | undefined;
    try {
      // `null` is an explicit author value (for example, a form clearing an
      // initially bound payload). An omitted value must stay omitted so the
      // protocol's optional action-input grammar, and only that grammar,
      // supplies its default. The public generic signature keeps typed Action
      // inputs required; this hook also serves dynamic actions whose input is
      // intentionally absent.
      const actionInput = overrideInput === undefined ? input : overrideInput;
      const executeAction = hostApi.executeAction as PluginUiActionExecutionWithOptionalInput;
      const result = await executeAction(action, actionInput, {
        ...options,
        onIssued: (issuedRequestId) => {
          requestId = issuedRequestId;
          options?.onIssued?.(issuedRequestId);
        },
      });
      settled = { ...settledFromResult(result), ...(requestId === undefined ? {} : { requestId }) };
    } catch (error) {
      const rejection = projectPluginActionRejectionV1<JsonValue>(error, translateRef.current);
      settled = (rejection.status === 'error' || rejection.status === 'outcomeUnknown')
        && rejection.requestId === undefined && requestId !== undefined
        ? { ...rejection, requestId }
        : rejection;
    }

    if (pendingRef.current === pending) pendingRef.current = null;
    finish();
    if (mountedRef.current) {
      setExecutionRecord((current) => current.token === bindingToken
        ? { token: bindingToken, execution: settled }
        : current);
    }
    return settled;
  }, [action, bindingToken, hostApi, input]);

  const reset = useCallback(() => {
    if (pendingRef.current?.token !== bindingToken) {
      setExecutionRecord({ token: bindingToken, execution: { status: 'idle' } });
    }
  }, [bindingToken]);

  return { execution, execute, reset, pendingApproval: execution.status === 'pending' ? surface.pendingApproval ?? null : null };
}
