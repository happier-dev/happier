import type { AgentAcpInFlightSteerDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';

import type { AcpBackend } from '@/agent/acp/AcpBackend';

/** Complete projection before the composer installs the dispatched input's authority. */
export function prepareAcpSteer(
  steer: AgentAcpInFlightSteerDefinition,
  input: Parameters<AgentAcpInFlightSteerDefinition['buildParams']>[0],
): ReturnType<typeof AgentRuntimeJsonValueV1Schema.parse> {
  return AgentRuntimeJsonValueV1Schema.parse(steer.buildParams(input));
}

export function observeAcpSteerReceipt(
  steer: AgentAcpInFlightSteerDefinition,
  params: NonNullable<ReturnType<typeof prepareAcpSteer>>,
) {
  const project = steer.projectDeliveryUpdate;
  if (!project) return null;
  const receipt = Promise.withResolvers<'accepted' | 'rejected'>();
  return {
    result: receipt.promise,
    observe(update: unknown) {
      const disposition = project(params, AgentRuntimeJsonValueV1Schema.parse(update));
      if (disposition) receipt.resolve(disposition);
    },
    finish() {
      receipt.reject(new Error('ACP turn ended without an exact steer receipt'));
    },
  };
}

/** The native codec describes evidence; the composer remains the input custody owner. */
export function deliverAcpSteer(
  backend: Pick<AcpBackend, 'requestExtension'>,
  steer: AgentAcpInFlightSteerDefinition,
  params: NonNullable<ReturnType<typeof prepareAcpSteer>>,
  signal: AbortSignal,
  observed: ReturnType<typeof observeAcpSteerReceipt>,
): Promise<'accepted' | 'rejected'> {
  const receiptLifetime = observed ? new AbortController() : null;
  const requestSignal = receiptLifetime ? AbortSignal.any([signal, receiptLifetime.signal]) : signal;
  const disposition = backend.requestExtension(steer.method, params, { signal: requestSignal }).then<'accepted' | 'rejected'>((raw) => {
    const response = AgentRuntimeJsonValueV1Schema.parse(raw);
    if (steer.isRejected?.(response) === true) return 'rejected';
    if (steer.isAccepted(response)) return observed?.result ?? 'accepted';
    throw new Error('ACP provider steer extension did not establish input custody');
  });
  return observed ? Promise.race([disposition, observed.result]).finally(() => receiptLifetime?.abort()) : disposition;
}
