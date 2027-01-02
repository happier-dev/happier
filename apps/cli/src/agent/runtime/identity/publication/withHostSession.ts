import type { HostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import type {
  RuntimeTurnMessage,
  RuntimeTurnOperations,
} from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { NormalizedRuntimeEventPublication } from '@/agent/runtime/events/createNormalizedRuntimeEventWriter';
import { createNormalizedRuntimeEventPublicationHub } from '@/agent/runtime/events/createNormalizedRuntimeEventPublicationHub';
import { resolveHostSessionRuntimeFactoryResult } from '@/agent/runtime/session/loop/factoryResult';
import { applyRuntimeDescriptorSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { readRuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol';
import type { Metadata } from '@/api/types';
import { logger } from '@/ui/logger';
import { applySessionOwnerRuntimeFacts, readRuntimeCapabilitiesFact } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { readAgentRuntimeFacetsV1 } from '@happier-dev/protocol/sessions/metadata/agentRuntimeFacetsV1';

function resolveOpenedRuntimeDescriptorV1(params: Readonly<{
  agentId: string;
  descriptor: unknown;
}>): RuntimeDescriptorV1 | null {
  const descriptor = readRuntimeDescriptorV1(params.descriptor);
  return descriptor?.agentId === params.agentId ? descriptor : null;
}

function capabilityRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : null;
}

function mergeRuntimeCapabilities(hostCapabilities: unknown, agentCapabilities: unknown): unknown {
  if (
    hostCapabilities
    && typeof hostCapabilities === 'object'
    && !Array.isArray(hostCapabilities)
    && agentCapabilities
    && typeof agentCapabilities === 'object'
    && !Array.isArray(agentCapabilities)
  ) {
    const hostBackend = capabilityRecord(Reflect.get(hostCapabilities, 'backend'));
    const agentBackend = capabilityRecord(Reflect.get(agentCapabilities, 'backend'));
    const hostSession = capabilityRecord(hostBackend?.session);
    const agentSession = capabilityRecord(agentBackend?.session);
    const hostMedia = capabilityRecord(hostSession?.media);
    const agentMedia = capabilityRecord(agentSession?.media);
    return {
      ...hostCapabilities,
      ...agentCapabilities,
      ...(hostBackend && agentBackend ? { backend: {
        ...hostBackend,
        ...agentBackend,
        ...(hostSession && agentSession ? { session: {
          ...hostSession,
          ...agentSession,
          ...(hostMedia && agentMedia ? { media: { ...hostMedia, ...agentMedia } } : {}),
        } } : {}),
      } } : {}),
    };
  }
  return agentCapabilities;
}

function wrapRuntimeTurnOperationsWithPublication(params: Readonly<{
  runtime: RuntimeTurnOperations;
  identity: NormalizedRuntimeEventPublication;
}>): RuntimeTurnOperations {
  const readRespondToPermission = () => params.runtime.permissionCapability === 'responds'
    ? params.runtime.respondToPermission
    : undefined;
  const hub = createNormalizedRuntimeEventPublicationHub<RuntimeTurnMessage>({
    // `runtimeDescriptor.agent` is Agent-owned and opaque. Native Session
    // identity has its own `identity.providerSessionId` publication path; a
    // generic host wrapper must never synthesize fields inside the descriptor.
    identity: params.identity,
    subscribeUpstream: (handler) => params.runtime.subscribeRuntimeEvents(handler),
  });

  return Object.freeze({
    get permissionCapability() {
      return params.runtime.permissionCapability;
    },
    beginTurnLifecycle() {
      params.runtime.beginTurnLifecycle();
    },
    async sendTurnPrompt(prompt, meta) {
      await params.runtime.sendTurnPrompt(prompt, meta);
      hub.publishFallbackIdentity();
    },
    ...(typeof params.runtime.compactContext === 'function'
      ? {
          async compactContext(command: string) {
            await params.runtime.compactContext!(command);
          },
        }
      : {}),
    ...(params.runtime.readSessionCompactionCapability
      ? { readSessionCompactionCapability: () => params.runtime.readSessionCompactionCapability!() }
      : {}),
    ...(params.runtime.compact
      ? { compact: (...args: Parameters<NonNullable<RuntimeTurnOperations['compact']>>) => params.runtime.compact!(...args) }
      : {}),
    async steerInFlightTurn(message, meta) {
      await params.runtime.steerInFlightTurn(message, meta);
    },
    async waitForTurnCompletion(opts) {
      await params.runtime.waitForTurnCompletion(opts);
    },
    subscribeRuntimeEvents(handler) {
      const unsubscribe = hub.subscribe(handler);
      hub.publishFallbackIdentity();
      return unsubscribe;
    },
    subscribeRuntimeIdentityPublication(handler) {
      const unsubscribe = hub.subscribeIdentityPublication(handler);
      hub.publishFallbackIdentity();
      return unsubscribe;
    },
    get respondToPermission() {
      const respondToPermission = readRespondToPermission();
      return respondToPermission
        ? async (requestId: string, approved: boolean) => await respondToPermission(requestId, approved)
        : undefined;
    },
    cancelTurn: reason => params.runtime.cancelTurn(reason),
    ...(typeof params.runtime.readActiveTurnInputId === 'function'
      ? {
          readActiveTurnInputId() {
            return params.runtime.readActiveTurnInputId?.() ?? null;
          },
        }
      : {}),
    ...(params.runtime.hasOtherActiveTurnInputs
      ? { hasOtherActiveTurnInputs: params.runtime.hasOtherActiveTurnInputs.bind(params.runtime) }
      : {}),
    ...(typeof params.runtime.readTurnStartingInputId === 'function'
      ? {
          readTurnStartingInputId(turnId: string) {
            return params.runtime.readTurnStartingInputId?.(turnId) ?? null;
          },
        }
      : {}),
    ...(typeof params.runtime.readCurrentTurnAuthorityInput === 'function'
      ? { readCurrentTurnAuthorityInput: params.runtime.readCurrentTurnAuthorityInput.bind(params.runtime) }
      : {}),
    ...(typeof params.runtime.prepareTerminalPresentation === 'function'
      ? {
          async prepareTerminalPresentation(request: Parameters<NonNullable<RuntimeTurnOperations['prepareTerminalPresentation']>>[0]) {
            return await params.runtime.prepareTerminalPresentation!(request);
          },
        }
      : {}),
    ...(params.runtime.getRuntimeLifetimeSignal
      ? { getRuntimeLifetimeSignal: params.runtime.getRuntimeLifetimeSignal.bind(params.runtime) }
      : {}),
    readSessionIdentity() {
      return params.runtime.readSessionIdentity();
    },
    ...(params.runtime.describeExternalTranscriptSource && {
      describeExternalTranscriptSource: (identity: Parameters<NonNullable<RuntimeTurnOperations['describeExternalTranscriptSource']>>[0]) =>
        params.runtime.describeExternalTranscriptSource!(identity),
    }),
    async updateSessionRuntimeConfig(update) {
      return await params.runtime.updateSessionRuntimeConfig(update);
    },
    async resetOrDisposeRuntime(reason, nextSessionOpenIntent) {
      try {
        await params.runtime.resetOrDisposeRuntime(reason, nextSessionOpenIntent);
      } finally {
        if (!nextSessionOpenIntent) hub.dispose();
      }
    },
  });
}

export function withHostSessionRuntimeIdentityPublication(params: Readonly<{
  plan: HostSessionRuntimePlan;
  identity: NormalizedRuntimeEventPublication;
}>): HostSessionRuntimePlan {
  const augmentSessionMetadata = params.plan.config.augmentSessionMetadata;
  const configWithInitialRuntimeIdentity = params.identity.runtimeDescriptor
    ? {
        ...params.plan.config,
        augmentSessionMetadata(metadata: Metadata): Metadata {
          const augmented = augmentSessionMetadata ? augmentSessionMetadata(metadata) : metadata;
          return applyRuntimeDescriptorSessionMetadata(
            augmented,
            params.identity.runtimeDescriptor,
          ) as Metadata;
        },
      }
    : params.plan.config;
  const createSessionRuntime = params.plan.config.createSessionRuntime;
  if (typeof createSessionRuntime !== 'function') {
    return {
      ...params.plan,
      config: configWithInitialRuntimeIdentity,
    };
  }

  return {
    ...params.plan,
    config: {
      ...configWithInitialRuntimeIdentity,
      async createSessionRuntime(runtimeParams) {
        const createdRuntime = await createSessionRuntime(runtimeParams);
        const {
          runtime,
          nativeRuntime,
          terminalRemoteModeLoop,
          configuration,
          runtimeDescriptorV1,
          daemonOpenIdentityPublication,
          publishOwnerRuntimeFacts,
          runtimeCapabilities,
          skillsDelivered,
          admittedProviderBindingHandoff,
        } = resolveHostSessionRuntimeFactoryResult(createdRuntime);
        const openedRuntimeDescriptor = resolveOpenedRuntimeDescriptorV1({
          agentId: params.plan.agentId,
          descriptor: runtimeDescriptorV1,
        });
        const identity = {
          ...params.identity,
          ...(openedRuntimeDescriptor
            ? { runtimeDescriptor: openedRuntimeDescriptor }
            : {}),
          ...(runtimeCapabilities
            ? {
                runtimeCapabilities: mergeRuntimeCapabilities(
                  params.identity.runtimeCapabilities,
                  runtimeCapabilities,
                ),
              }
            : {}),
        };
        try {
          // Another person's Session without their sign-in: nobody here can save its private details.
          if (openedRuntimeDescriptor && !daemonOpenIdentityPublication
            && runtimeParams.session.hasOwnerMetadataAuthority?.() !== false) {
            // The conversation is saved now. Facts that are already known go with it; the publication
            // subscription writes later ones and finds nothing to change for these. Capabilities go
            // with their selection, so a reopened Session never loses the saved one in between.
            const capabilitySelection = runtimeParams.readCapabilityApplyAgentFacts?.({ runtimeDescriptorV1: openedRuntimeDescriptor });
            const capabilities = capabilitySelection && identity.runtimeCapabilities ? readRuntimeCapabilitiesFact(identity.runtimeCapabilities, capabilitySelection) : undefined;
            const facets = readAgentRuntimeFacetsV1(identity.runtimeFacets);
            const facts = publishOwnerRuntimeFacts ? {} : {
              ...(capabilitySelection ? { capabilitySelection } : {}),
              ...(capabilities ? { agentRuntimeCapabilitiesV1: capabilities } : {}),
              ...(facets ? { agentRuntimeFacetsV1: facets } : {}),
            };
            const write = async () => await runtimeParams.session.updateMetadata((metadata) => applySessionOwnerRuntimeFacts(
              applyRuntimeDescriptorSessionMetadata(metadata, openedRuntimeDescriptor) as Metadata, facts));
            // The Agent is open and has no input yet. Ending here would lose both, so this write waits for the Home;
            // written again, it changes nothing that already arrived.
            const publish = () => runtimeParams.readStartupHome ? runtimeParams.readStartupHome(write) : write();
            if (runtimeParams.deferRuntimeIdentityUntilBirth) await runtimeParams.deferRuntimeIdentityUntilBirth(publish);
            else await publish();
          }
        } catch (error) {
          try {
            await (nativeRuntime ?? runtime).resetOrDisposeRuntime('runtime_recovery');
          } catch (cleanupError) {
            logger.warn('[HostSession] Failed to release the runtime after identity publication failed', cleanupError);
          }
          throw error;
        }
        return {
          operations: wrapRuntimeTurnOperationsWithPublication({
            runtime,
            identity,
          }),
          nativeRuntime,
          terminalRemoteModeLoop,
          ...(createdRuntime.prepareStartupPresentation
            ? { prepareStartupPresentation: createdRuntime.prepareStartupPresentation }
            : {}),
          ...(configuration ? { configuration } : {}),
          ...(skillsDelivered !== undefined ? { skillsDelivered } : {}),
          ...(openedRuntimeDescriptor ? { runtimeDescriptorV1: openedRuntimeDescriptor } : {}),
          ...(daemonOpenIdentityPublication ? { daemonOpenIdentityPublication } : {}),
          ...(publishOwnerRuntimeFacts ? { publishOwnerRuntimeFacts } : {}),
          ...(runtimeCapabilities ? { runtimeCapabilities } : {}),
          ...(admittedProviderBindingHandoff
            ? { admittedProviderBindingHandoff }
            : {}),
        };
      },
    },
  };
}
