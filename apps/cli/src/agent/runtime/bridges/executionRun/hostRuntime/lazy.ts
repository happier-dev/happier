import type {
  ExecutionRunHostRuntime,
  ExecutionRunHostRuntimeMessageHandler,
  ExecutionRunHostRuntimeEvent,
  ExecutionRunPermissionCapability,
} from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { wrapExecutionRunHostRuntime } from './wrap';
import { ExecutionRunRejectedStartError } from '../errors';

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readPermissionCapability(value: unknown): ExecutionRunPermissionCapability | null {
  return value === 'responds' || value === 'inline' || value === 'static' ? value : null;
}

function readRuntimePermissionCapability(
  value: unknown,
): ExecutionRunPermissionCapability | null | undefined {
  const record = readRecord(value);
  if (!record) return null;

  let sawMalformedPermissionData = false;
  if (Object.prototype.hasOwnProperty.call(record, 'permissions')) {
    const permissions = readRecord(record.permissions);
    if (!permissions) {
      sawMalformedPermissionData = true;
    } else if (Object.prototype.hasOwnProperty.call(permissions, 'capability')) {
      const capability = readPermissionCapability(permissions.capability);
      if (capability) return capability;
      sawMalformedPermissionData = true;
    }
  }

  if (Object.prototype.hasOwnProperty.call(record, 'permissionCapability')) {
    const capability = readPermissionCapability(record.permissionCapability);
    if (capability) return capability;
    sawMalformedPermissionData = true;
  }

  return sawMalformedPermissionData ? null : undefined;
}

export function createLazyExecutionRunHostRuntime(params: Readonly<{
  resolveRuntime: (signal: AbortSignal) => Promise<ExecutionRunHostRuntime>;
  ownsDetachedAgentProcesses?: boolean;
  onProvisionRuntime?: (runtimeId: string) => Promise<void>;
  /** Exact materialization recovery; only a proven, unaccepted initial input reaches it. */
  recoverRejectedStart?: (error: ExecutionRunRejectedStartError) => Promise<boolean>;
  resetResolvedRuntime?: () => void;
}>): ExecutionRunHostRuntime {
  const handlers = new Set<ExecutionRunHostRuntimeMessageHandler>();
  const unsubscribeByHandler = new Map<ExecutionRunHostRuntimeMessageHandler, () => void>();
  const runtimeEventHandlers = new Set<(event: ExecutionRunHostRuntimeEvent) => void>();
  const unsubscribeRuntimeEvents = new Map<(event: ExecutionRunHostRuntimeEvent) => void, () => void>();
  let resolvedRuntimePromise: Promise<ExecutionRunHostRuntime> | null = null;
  let resolvedRuntime: ExecutionRunHostRuntime | null = null;
  let runtimeProvisionPromise: Promise<string> | null = null;
  let disposePromise: Promise<void> | null = null;
  let disposed = false;
  let ownedProcessStopRequested = false;
  let activeRuntimeId: string | null = null;
  let permissionCapability: ExecutionRunPermissionCapability | null = null;
  const lifetime = new AbortController();
  let unsubscribeLifetime: (() => void) | null = null;
  let initialInputAccepted = false;
  let resumed = false;
  let startupRecoveryActive = false;

  const attachQueuedHandlers = (runtime: ExecutionRunHostRuntime): void => {
    for (const handler of runtimeEventHandlers) {
      if (!unsubscribeRuntimeEvents.has(handler)) {
        const unsubscribe = runtime.subscribeRuntimeEvents?.(handler);
        if (unsubscribe) unsubscribeRuntimeEvents.set(handler, unsubscribe);
      }
    }
    for (const handler of handlers) {
      if (!handlers.has(handler) || unsubscribeByHandler.has(handler)) continue;
      unsubscribeByHandler.set(handler, runtime.subscribeMessages((message) => {
        if (message.type === 'event' && message.name === 'runtime.capabilities') {
          const nextPermissionCapability = readRuntimePermissionCapability(message.payload);
          if (nextPermissionCapability !== undefined) {
            permissionCapability = nextPermissionCapability ?? 'static';
          }
        }
        handler(message);
      }));
    }
  };

  const resolveRuntime = async (): Promise<ExecutionRunHostRuntime> => {
    if (disposed || ownedProcessStopRequested) throw new Error('Lazy execution-run runtime is disposed');
    if (resolvedRuntimePromise) {
      return await resolvedRuntimePromise;
    }

    resolvedRuntimePromise = (async () => {
      const runtime = await params.resolveRuntime(lifetime.signal);
      if (disposed || ownedProcessStopRequested) {
        await runtime.dispose();
        throw new Error('Lazy execution-run runtime is disposed');
      }
      resolvedRuntime = runtime;
      const runtimeLifetime = runtime.getRuntimeLifetimeSignal();
      const onRuntimeAbort = () => lifetime.abort(runtimeLifetime.reason);
      if (runtimeLifetime.aborted) {
        onRuntimeAbort();
      } else {
        runtimeLifetime.addEventListener('abort', onRuntimeAbort, { once: true });
        unsubscribeLifetime = () => runtimeLifetime.removeEventListener('abort', onRuntimeAbort);
      }
      permissionCapability = runtime.permissionCapability ?? permissionCapability;
      attachQueuedHandlers(runtime);
      return runtime;
    })();

    return await resolvedRuntimePromise;
  };

  const refreshPermissionCapability = (runtime: ExecutionRunHostRuntime): void => {
    permissionCapability = runtime.permissionCapability ?? permissionCapability;
  };

  const retireUnacceptedRuntime = async (): Promise<void> => {
    // Retire subscriptions before disposing the native occurrence: its own
    // lifetime ends, while the unaccepted Run remains live for the next member.
    unsubscribeLifetime?.();
    unsubscribeLifetime = null;
    for (const unsubscribe of unsubscribeByHandler.values()) unsubscribe();
    unsubscribeByHandler.clear();
    for (const unsubscribe of unsubscribeRuntimeEvents.values()) unsubscribe();
    unsubscribeRuntimeEvents.clear();
    await resolvedRuntime?.dispose();
    lifetime.signal.throwIfAborted();
    params.resetResolvedRuntime?.();
    resolvedRuntime = null;
    resolvedRuntimePromise = null;
    permissionCapability = null;
    activeRuntimeId = null;
  };

  const recoverRejectedStart = async (error: unknown): Promise<boolean> => {
    if (!(error instanceof ExecutionRunRejectedStartError) || initialInputAccepted || resumed
      || !params.recoverRejectedStart) return false;
    startupRecoveryActive = true;
    try {
      lifetime.signal.throwIfAborted();
      if (!await params.recoverRejectedStart(error)) return false;
      lifetime.signal.throwIfAborted();
      await retireUnacceptedRuntime();
      return true;
    } finally {
      startupRecoveryActive = false;
    }
  };

  const respondToPermission = async (...args: Parameters<NonNullable<ExecutionRunHostRuntime['respondToPermission']>>) => {
    if (!activeRuntimeId) {
      if (!runtimeProvisionPromise) {
        return { delivered: false as const, reason: 'no_active_session' as const };
      }
      await runtimeProvisionPromise;
    }
    const runtime = await resolveRuntime();
    const runtimeResponder = permissionCapability === 'responds'
      ? runtime.respondToPermission
      : undefined;
    if (!runtimeResponder) {
      return { delivered: false as const, reason: 'no_active_session' as const };
    }
    return await runtimeResponder(...args);
  };

  const stopOwnedProcesses = async (): Promise<void> => {
    // An unresolved backend cannot start an Agent after Stop succeeds. A
    // resolved backend already owns any process it has admitted.
    ownedProcessStopRequested = true;
    await resolvedRuntime?.stopOwnedProcesses?.();
  };

  return wrapExecutionRunHostRuntime({
    readPermissionCapability: () => permissionCapability ?? undefined,
    readPendingPermissionRequests: () => resolvedRuntime?.readPendingPermissionRequests?.bind(resolvedRuntime),
    readInteraction: () => resolvedRuntime?.interaction,
    readCancelActiveTurn: () => resolvedRuntime?.cancelActiveTurn?.bind(resolvedRuntime),
    readDirectVoiceTurn: () => resolvedRuntime?.streamDirectVoiceTurn,
    readExecuteAction: () => async (actionId, input, actionRequestId) => {
      const runtime = await resolveRuntime();
      return runtime.executeAction
        ? await runtime.executeAction(actionId, input, actionRequestId)
        : { ok: false, errorCode: 'execution_run_not_allowed', error: 'This runtime has no Session Action transport.' };
    },
    readVoiceImageDestination: () => resolvedRuntime?.voiceImageDestination,
    readToolNormalizationSource: () => resolvedRuntime?.toolNormalizationSource,
    readStopOwnedProcesses: () => params.ownsDetachedAgentProcesses ? stopOwnedProcesses : resolvedRuntime?.stopOwnedProcesses?.bind(resolvedRuntime),
    async readResumeSupport(opts) {
      const runtime = await resolveRuntime();
      return await runtime.readResumeSupport(opts);
    },
    readPrepareInputBudget: () => async () => {
      const runtime = await resolveRuntime();
      return await runtime.prepareInputBudget?.();
    },
    readProviderSessionId: () => resolvedRuntime?.readProviderSessionId?.bind(resolvedRuntime),
    readOwnedVendorSessionId: () => resolvedRuntime?.readOwnedVendorSessionId?.bind(resolvedRuntime),
    readModelContextWindowTokens: () => resolvedRuntime?.readModelContextWindowTokens?.bind(resolvedRuntime),
    readCanContinueAfterCancellation: () => resolvedRuntime?.canContinueAfterCancellation?.bind(resolvedRuntime),
    async provisionRuntime(opts) {
      resumed = Boolean(opts?.resumeRuntimeId);
      const provisionPromise = (async () => {
        if (opts?.refreshConnectedServices) {
          startupRecoveryActive = true;
          try {
            lifetime.signal.throwIfAborted();
            await retireUnacceptedRuntime();
          } finally {
            startupRecoveryActive = false;
          }
        }
        for (;;) {
          const runtime = await resolveRuntime();
          let started: Awaited<ReturnType<ExecutionRunHostRuntime['provisionRuntime']>>;
          try { started = await runtime.provisionRuntime(opts?.refreshConnectedServices ? undefined : opts); }
          catch (error) {
            if (await recoverRejectedStart(error)) continue;
            throw error;
          }
          if (opts?.initialPrompt !== undefined) initialInputAccepted = true;
          activeRuntimeId = started.runtimeId;
          refreshPermissionCapability(runtime);
          await params.onProvisionRuntime?.(started.runtimeId);
          return started.runtimeId;
        }
      })();
      runtimeProvisionPromise = provisionPromise;
      try {
        const runtimeId = await provisionPromise;
        return { runtimeId };
      } finally {
        if (runtimeProvisionPromise === provisionPromise) {
          runtimeProvisionPromise = null;
        }
      }
    },
    async deliverInput(runtimeId, input, context) {
      let replacementNeedsProvision = false;
      for (;;) {
        const runtime = await resolveRuntime();
        if (replacementNeedsProvision) {
          const started = await runtime.provisionRuntime();
          runtimeId = started.runtimeId;
          refreshPermissionCapability(runtime);
        }
        activeRuntimeId = runtimeId;
        try {
          const result = await runtime.deliverInput(runtimeId, input, context);
          if (result.status === 'admitted') initialInputAccepted = true;
          return result;
        } catch (error) {
          if (await recoverRejectedStart(error)) {
            replacementNeedsProvision = true;
            continue;
          }
          throw error;
        }
      }
    },
    readSteerInput: () => {
      const steerInput = resolvedRuntime?.steerInput;
      return steerInput
        ? async (runtimeId, input, context) => {
            const runtime = await resolveRuntime();
            activeRuntimeId = runtimeId;
            return await steerInput.call(runtime, runtimeId, input, context);
          }
        : undefined;
    },
    getRuntimeLifetimeSignal: () => lifetime.signal,
    readSubscribeProviderInputOutcomes: () => resolvedRuntime?.subscribeProviderInputOutcomes?.bind(resolvedRuntime),
    readSubscribeRuntimeEvents: () => handler => {
      runtimeEventHandlers.add(handler);
      if (resolvedRuntime) attachQueuedHandlers(resolvedRuntime);
      return () => {
        runtimeEventHandlers.delete(handler);
        unsubscribeRuntimeEvents.get(handler)?.();
        unsubscribeRuntimeEvents.delete(handler);
      };
    },
    readActiveTurnAdmissionWitness: () => resolvedRuntime?.readActiveTurnAdmissionWitness?.bind(resolvedRuntime),
    async cancel(runtimeId) {
      if (startupRecoveryActive) {
        lifetime.abort(new Error('Execution-run startup recovery aborted'));
        return;
      }
      if (!activeRuntimeId) {
        if (!runtimeProvisionPromise) return;
        await runtimeProvisionPromise;
      }
      if (!activeRuntimeId || !resolvedRuntimePromise) return;
      const runtime = await resolveRuntime();
      await runtime.cancel(runtimeId);
    },
    subscribeMessages(handler) {
      handlers.add(handler);
      void resolvedRuntimePromise?.then((runtime) => {
        if (!handlers.has(handler) || unsubscribeByHandler.has(handler)) return;
        unsubscribeByHandler.set(handler, runtime.subscribeMessages(handler));
      }).catch(() => {});
      return () => {
        handlers.delete(handler);
        unsubscribeByHandler.get(handler)?.();
        unsubscribeByHandler.delete(handler);
      };
    },
    readRespondToPermission: () => permissionCapability === 'responds' ? respondToPermission : undefined,
    readAbortPendingPermissionRequests: () => resolvedRuntime?.abortPendingPermissionRequests
      ? async (reason) => await resolvedRuntime?.abortPendingPermissionRequests?.(reason)
      : undefined,
    readWaitForTurnCompletion: () => resolvedRuntime?.waitForTurnCompletion
      ? async (timeoutMs) => {
          const runtime = await resolveRuntime();
          return await runtime.waitForTurnCompletion?.(timeoutMs);
        }
      : undefined,
    readProbeTurnLiveness: () => resolvedRuntime?.probeTurnLiveness
      ? async (runtimeId) => {
          const runtime = await resolveRuntime();
          const probeTurnLiveness = runtime.probeTurnLiveness;
          if (typeof probeTurnLiveness !== 'function') {
            return { active: false };
          }
          return await probeTurnLiveness(runtimeId);
        }
      : undefined,
    async dispose() {
      if (disposePromise) {
        return await disposePromise;
      }
      disposed = true;
      lifetime.abort();
      unsubscribeLifetime?.();
      unsubscribeLifetime = null;
      activeRuntimeId = null;
      handlers.clear();
      runtimeEventHandlers.clear();
      disposePromise = (async () => {
        for (const unsubscribe of unsubscribeByHandler.values()) {
          unsubscribe();
        }
        unsubscribeByHandler.clear();
        for (const unsubscribe of unsubscribeRuntimeEvents.values()) unsubscribe();
        unsubscribeRuntimeEvents.clear();
        if (resolvedRuntime) {
          await resolvedRuntime.dispose();
          return;
        }
        if (resolvedRuntimePromise) {
          void resolvedRuntimePromise.then(
            async (runtime) => await runtime.dispose(),
            () => undefined,
          ).catch(() => undefined);
        }
      })();
      return await disposePromise;
    },
  });
}
