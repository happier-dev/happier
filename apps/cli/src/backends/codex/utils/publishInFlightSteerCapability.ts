import type { AgentState } from '@/api/types';
import {
  publishInFlightSteerCapability as publishSharedInFlightSteerCapability,
  type InFlightSteerCapabilityRuntime,
} from '@/agent/runtime/publishInFlightSteerCapability';

export function publishInFlightSteerCapability(opts: {
  session: { updateAgentState: (updater: (current: AgentState) => AgentState) => Promise<void> | void };
  runtime: InFlightSteerCapabilityRuntime;
  nowMs?: () => number;
}): void {
  publishSharedInFlightSteerCapability({
    ...opts,
    logPrefix: '[codex]',
  });
}
