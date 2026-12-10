import { AGENT_STARTUP_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import type { PluginDiagnosticData } from '../diagnostics.js';
import { PluginError } from '../errors.js';
import { publishAgentSessionInputCustody } from './projections.js';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent, AgentSessionSendRequest } from './session.js';

type CloudEvent<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
  : never;

const unsupportedCloudPermissionPolicy: PluginDiagnosticData = {
  code: 'cloud_permission_policy_unsupported',
  message: AGENT_STARTUP_FAILURE_PREVIEWS.cloud_permission_policy_unsupported,
  severity: 'error',
};

export function createCloudTurnRuntime(
  request: AgentSessionOpenRequest,
  contextSignal: AbortSignal,
  usageReporting: 'supported' | 'unsupported' = 'unsupported',
) {
  const configuration = request.configuration;
  const permissionIntent = configuration?.permissionIntent.value;
  if (configuration?.workspaceWrites === 'deny' || configuration?.unlistedTools !== undefined
    || (permissionIntent && permissionIntent !== 'default' && permissionIntent !== 'yolo')) {
    throw new PluginError({
      code: unsupportedCloudPermissionPolicy.code,
      message: unsupportedCloudPermissionPolicy.message,
      effectAttempted: false,
      retryable: false,
    });
  }

  const lifetime = new AbortController();
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;

  function stamp<Event extends CloudEvent>(event: Event) {
    return { ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs: Date.now() };
  }

  function emit(event: CloudEvent) {
    const published = stamp(event);
    for (const listener of listeners) listener(published);
  }

  function signalFor(signal?: AbortSignal) {
    return AbortSignal.any(signal ? [contextSignal, lifetime.signal, signal] : [contextSignal, lifetime.signal]);
  }

  function reject(input: AgentSessionSendRequest, diagnostic: PluginDiagnosticData) {
    publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
    return { status: 'rejected' as const, diagnostic, retryable: false };
  }

  function readTurnRefusal(input: AgentSessionSendRequest, signal: AbortSignal, invalidInput: PluginDiagnosticData): PluginDiagnosticData | undefined {
    if (signal.aborted || input.delivery.kind === 'steer' || input.input.structuredInput !== undefined
      || input.input.outputSchema !== undefined || !input.input.text.trim()) {
      return invalidInput;
    }

    // The vendor retains its own policy. These adapters cannot enforce a caller's
    // narrower ceiling or a mediated source's approval restrictions.
    const authority = input.causalPermissionAuthority;
    if (authority?.sourceAuthority || (authority && authority.admittedPermissionCeiling !== 'yolo')
      || (request.machineAllowedPermissionIntents && !request.machineAllowedPermissionIntents.includes('yolo'))) {
      return unsupportedCloudPermissionPolicy;
    }
  }

  const runtime = {
    nativeGoalControlsSupported: false,
    inFlightSteerSupported: false,
    explicitTurnCancellationSupported: false,
    skillsDelivered: false,
    functionToolsDelivered: false,
    runtimeCapabilities: {
      localControl: null,
      sessionStorage: null,
      tools: null,
      handoff: null,
      executionRun: { supported: false },
      backend: { session: { media: { acceptsImageInput: { supported: false } } } },
      sessionCapabilities: {
        sessionListing: 'unsupported',
        sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' },
        compaction: null,
        usageReporting,
      },
    },
    watch(listener) {
      listeners.add(listener);
      return { dispose() { listeners.delete(listener); } };
    },
    dispose() {
      lifetime.abort();
      listeners.clear();
    },
  } satisfies Pick<AgentSessionRuntime, 'nativeGoalControlsSupported' | 'inFlightSteerSupported' | 'skillsDelivered'
    | 'functionToolsDelivered' | 'explicitTurnCancellationSupported' | 'runtimeCapabilities' | 'watch' | 'dispose'>;

  return { runtime, stamp, emit, signalFor, reject, readTurnRefusal };
}
