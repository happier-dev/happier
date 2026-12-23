import { AGENT_STARTUP_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import type { PluginDiagnosticData } from '../diagnostics.js';
import { PluginError } from '../errors.js';
import type { AgentSessionInputFilesService } from './context.js';
import { publishAgentSessionInputCustody } from './projections.js';
import type {
  AgentSessionConfigurationResult,
  AgentSessionConfigurationSnapshot,
  AgentSessionConfigurationUpdate,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
} from './session.js';

type CloudEvent<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
  : never;

const unsupportedCloudPermissionPolicy: PluginDiagnosticData = {
  code: 'cloud_permission_policy_unsupported',
  message: AGENT_STARTUP_FAILURE_PREVIEWS.cloud_permission_policy_unsupported,
  severity: 'error',
};

const unsupportedCloudConfiguration: PluginDiagnosticData = {
  code: 'cloud_configuration_unsupported',
  message: 'This Cloud session uses its original model, mode and options.',
  severity: 'error',
};

function haveSameTools(opened: readonly string[] | undefined, updated: readonly string[] | undefined): boolean {
  return opened === updated || (opened !== undefined && updated !== undefined
    && opened.length === updated.length && opened.every((tool, index) => tool === updated[index]));
}

function haveSameOptionValues(
  opened: AgentSessionConfigurationSnapshot['options'],
  updated: AgentSessionConfigurationUpdate['options'],
): boolean {
  return Object.entries(opened).every(([id, option]) => option.value === (updated[id]?.value ?? null))
    && Object.entries(updated).every(([id, option]) => option.value === (opened[id]?.value ?? null));
}

export function createCloudTurnRuntime(
  request: AgentSessionOpenRequest,
  contextSignal: AbortSignal,
  usageReporting: 'supported' | 'unsupported' = 'unsupported',
  imageInput?: Readonly<{ inputFiles: AgentSessionInputFilesService | undefined }>,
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
    const structured = input.input.structuredInput;
    const suppliesImages = imageInput !== undefined && structured && typeof structured === 'object' && 'imageInputs' in structured;
    if (signal.aborted || input.delivery.kind === 'steer' || (structured !== undefined && !suppliesImages)
      || input.input.outputSchema !== undefined || !input.input.text.trim()) {
      return invalidInput;
    }

    // The vendor owns its execution policy. Default is its original policy choice
    // only for a verified owner continuing the Default they selected at Start.
    const authority = input.causalPermissionAuthority;
    const usesOriginalDefault = authority?.admittedPermissionCeiling === 'default'
      && request.originalStartRequestedDefault === true && input.verifiedPresentOwner === true;
    if (authority?.sourceAuthority || (authority && authority.admittedPermissionCeiling !== 'yolo' && !usesOriginalDefault)
      || (request.machineAllowedPermissionIntents && !request.machineAllowedPermissionIntents.includes('yolo'))) {
      return unsupportedCloudPermissionPolicy;
    }
  }

  function readFixedConfigurationRefusal(update: AgentSessionConfigurationUpdate): PluginDiagnosticData | undefined {
    // Both fixed and configurable Cloud sessions keep the policy they opened with.
    const unchanged = {
      permissionIntent: (update.permissionIntent.value ?? 'default') === (configuration?.permissionIntent.value ?? 'default'),
      workspaceWrites: (update.workspaceWrites ?? 'allow') === (configuration?.workspaceWrites ?? 'allow'),
      allowedTools: haveSameTools(configuration?.allowedTools, update.allowedTools),
      unlistedTools: update.unlistedTools === configuration?.unlistedTools,
      nativeSandbox: update.nativeSandbox === configuration?.nativeSandbox,
      providerBinding: update.providerBinding === undefined,
      mcpToolPolicy: update.mcpToolPolicy === undefined,
    } satisfies Record<Exclude<keyof AgentSessionConfigurationUpdate, 'mode' | 'model' | 'options'>, boolean>;
    return Object.values(unchanged).every(Boolean) ? undefined : unsupportedCloudPermissionPolicy;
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
      backend: { session: { media: { acceptsImageInput: { supported: typeof imageInput?.inputFiles?.readVerifiedImage === 'function' } } } },
      sessionCapabilities: {
        sessionListing: 'unsupported',
        sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' },
        compaction: null,
        usageReporting,
      },
    },
    async updateConfiguration(update: AgentSessionConfigurationUpdate): Promise<AgentSessionConfigurationResult> {
      if (!configuration) return { status: 'unsupported', diagnostic: unsupportedCloudConfiguration };
      const refusal = readFixedConfigurationRefusal(update);
      if (refusal) return { status: 'unsupported', diagnostic: refusal };

      if (update.mode.value !== configuration.mode.value
        || update.model.value !== configuration.model.value
        || (update.model.selectionSource ?? 'inherited') !== (configuration.model.selectionSource ?? 'inherited')
        || !haveSameOptionValues(configuration.options, update.options)) {
        return { status: 'unsupported', diagnostic: unsupportedCloudConfiguration };
      }
      return { status: 'applied', changed: [] };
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
    | 'functionToolsDelivered' | 'explicitTurnCancellationSupported' | 'runtimeCapabilities' | 'updateConfiguration' | 'watch' | 'dispose'>;

  return { runtime, stamp, emit, signalFor, reject, readTurnRefusal, readFixedConfigurationRefusal };
}
