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
}): void {
  const capabilityFields = buildInFlightSteerCapabilityFields({
    runtime: opts.runtime,
    nowMs: opts.nowMs,
  });
  updateAgentStateBestEffort(
    opts.session,
    (currentState) => ({
      ...currentState,
      capabilities: {
        ...(currentState.capabilities && typeof currentState.capabilities === 'object' ? currentState.capabilities : {}),
        ...capabilityFields,
      },
    }),
    opts.logPrefix ?? '[runtime]',
    'publish_in_flight_steer_capability',
  );
}
