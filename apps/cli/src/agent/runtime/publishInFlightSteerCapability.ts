import type { AgentState, InFlightSteerUnavailableReason } from '@/api/types';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';

export type InFlightSteerCapabilityRuntime = {
  supportsInFlightSteer: () => boolean;
  supportsInFlightConfigApply?: () => boolean;
  canSteerPrompt?: () => boolean;
};

export function buildInFlightSteerCapabilityFields(opts: {
  runtime: InFlightSteerCapabilityRuntime;
  nowMs?: () => number;
}) {
  const supported = opts.runtime.supportsInFlightSteer() === true;
  const available = supported && (opts.runtime.canSteerPrompt?.() ?? supported) === true;
  const configApplySupported = supported && opts.runtime.supportsInFlightConfigApply?.() === true;
  const unavailableReason: InFlightSteerUnavailableReason | null = !supported
    ? 'backend_unsupported'
    : !available
      ? 'unsafe_window'
      : null;
  const stateAt = (opts.nowMs ?? Date.now)();
  return {
    inFlightSteer: supported,
    inFlightSteerSupported: supported,
    inFlightSteerAvailable: available,
    inFlightSteerUnavailableReason: unavailableReason,
    inFlightSteerStateAt: stateAt,
    inFlightConfigApplySupported: configApplySupported,
  } as const;
}

export function publishInFlightSteerCapability(opts: {
  session: { updateAgentState: (updater: (current: AgentState) => AgentState) => Promise<void> | void };
  runtime: InFlightSteerCapabilityRuntime;
  logPrefix?: string;
  nowMs?: () => number;
  isCurrent?: () => boolean;
  extraCapabilities?: Partial<NonNullable<AgentState['capabilities']>>;
}): Promise<boolean> {
  try {
    let applied = false;
    const result = opts.session.updateAgentState((currentState) => {
      if (opts.isCurrent && !opts.isCurrent()) {
        applied = false;
        return currentState;
      }
      const capabilityFields = buildInFlightSteerCapabilityFields({
        runtime: opts.runtime,
        nowMs: opts.nowMs,
      });
      applied = true;
      return {
        ...currentState,
        capabilities: {
          ...(currentState.capabilities && typeof currentState.capabilities === 'object' ? currentState.capabilities : {}),
          ...(opts.extraCapabilities ?? {}),
          ...capabilityFields,
        },
      };
    });
    return Promise.resolve(result).then(
      () => applied,
      (error) => {
        void updateAgentStateBestEffort(
          { updateAgentState: () => Promise.reject(error) },
          (currentState) => currentState,
          opts.logPrefix ?? '[runtime]',
          'publish_in_flight_steer_capability',
        );
        return false;
      },
    );
  } catch (error) {
    void updateAgentStateBestEffort(
      { updateAgentState: () => { throw error; } },
      (currentState) => currentState,
      opts.logPrefix ?? '[runtime]',
      'publish_in_flight_steer_capability',
    );
    return Promise.resolve(false);
  }
}
