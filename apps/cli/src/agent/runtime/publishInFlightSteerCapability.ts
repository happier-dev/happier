import type { AgentState, InFlightSteerUnavailableReason } from '@/api/types';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';

export type InFlightSteerCapabilityRuntime = {
  supportsInFlightSteer: () => boolean;
  supportsInFlightConfigApply?: () => boolean;
  canSteerPrompt?: () => boolean;
};

function buildInFlightSteerCapabilityFields(opts: {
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
}): Promise<void> {
  return updateAgentStateBestEffort(opts.session, (currentState) => {
    if (opts.isCurrent && !opts.isCurrent()) return currentState;
    const currentCapabilities = currentState.capabilities;
    const { inFlightSteerStateAt, ...fields } = buildInFlightSteerCapabilityFields(opts);
    const nextFields = { ...opts.extraCapabilities, ...fields };
    const keys = Object.keys(nextFields) as Array<keyof typeof nextFields>;
    if (keys.every((key) => currentCapabilities?.[key] === nextFields[key])) {
      return currentState;
    }
    return {
      ...currentState,
      capabilities: { ...currentCapabilities, ...nextFields, inFlightSteerStateAt },
    };
  }, opts.logPrefix ?? '[runtime]', 'publish_in_flight_steer_capability');
}
