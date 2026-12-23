import type {
  VoiceAdapterController,
  VoiceAdapterContextChannel,
  VoiceAdapterId,
  VoiceAdapterSurfaceCapabilities,
  VoiceAdapterRuntimeActionResult,
} from './types';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { projectVoiceProviderDescriptorSurfaceCapabilities } from '@/voice/registry/voiceProviderSurfaceCapabilities';
import { canAgentRealtimeVoiceStartNewConversation } from '@/voice/registry/resolveAgentRealtimeVoiceConversationBinding';
import {
  listExternalVoiceProviderRegistrations,
  subscribeExternalVoiceProviderRegistrations,
} from '@/voice/registry/externalVoiceProviderRegistrations';

type Registry = Readonly<{
  get: (id: VoiceAdapterId) => VoiceAdapterController | null;
  list: () => ReadonlyArray<VoiceAdapterController>;
  subscribe?: (listener: () => void) => () => void;
}>;

let controllers: VoiceAdapterController[] = [];
let controllersById = new Map<string, VoiceAdapterController>();
let cachedControllersList: ReadonlyArray<VoiceAdapterController> = Object.freeze([]);
const registryListeners = new Set<() => void>();
const providerRegistry = createDefaultVoiceProviderRegistry();

subscribeExternalVoiceProviderRegistrations(() => {
  rebuildControllers();
  for (const listener of registryListeners) listener();
});

function rebuildControllers(): void {
  const byId = new Map<string, VoiceAdapterController>();
  for (const controller of controllers) byId.set(controller.id, controller);
  for (const registration of listExternalVoiceProviderRegistrations()) {
    if (registration.adapter && !byId.has(registration.providerId)) {
      byId.set(registration.providerId, registration.adapter);
    }
  }
  controllersById = byId;
  cachedControllersList = Object.freeze([...byId.values()]);
}

export function registerVoiceAdapters(next: ReadonlyArray<VoiceAdapterController>): void {
  const seen = new Set<string>();
  controllers = next.flatMap((controller) => {
    const id = normalizeNonEmptyString(controller.id);
    if (id === null || seen.has(id)) return [];
    seen.add(id);
    return [{ ...controller, id }];
  });
  rebuildControllers();
  for (const listener of registryListeners) listener();
}

const REGISTRY: Registry = Object.freeze({
  get: (id: VoiceAdapterId) => {
    const normalizedId = normalizeNonEmptyString(id);
    return normalizedId === null ? null : controllersById.get(normalizedId) ?? null;
  },
  list: () => cachedControllersList,
  subscribe: (listener: () => void) => {
    registryListeners.add(listener);
    return () => { registryListeners.delete(listener); };
  },
});

rebuildControllers();

export function getVoiceAdapterRegistry(): Registry {
  return REGISTRY;
}

/** Sole fail-closed projection for adapter-owned surface semantics. */
export function resolveVoiceAdapterSurfaceCapabilities(
  adapterId: VoiceAdapterId,
  voiceSettings: unknown,
): VoiceAdapterSurfaceCapabilities | null {
  const adapter = getVoiceAdapterRegistry().get(adapterId);
  try {
    const capability = adapter?.resolveSurfaceCapabilities
      ? adapter.resolveSurfaceCapabilities(voiceSettings)
      : projectVoiceProviderDescriptorSurfaceCapabilities(providerRegistry.get(adapterId), voiceSettings);
    if (!capability
      || typeof capability.allowsGlobalStart !== 'boolean'
      || (capability.controlSessionScope !== 'surface' && capability.controlSessionScope !== 'global')
      || typeof capability.requiresVoiceAgentFeature !== 'boolean'
      || typeof capability.bargeInEnabled !== 'boolean'
      || (capability.agentRuntime !== undefined
        && (
          normalizeNonEmptyString(capability.agentRuntime.pluginId) === null
          || normalizeNonEmptyString(capability.agentRuntime.localId) === null
        ))
      || (capability.interruptionPolicy !== undefined
        && capability.interruptionPolicy !== 'disabled'
        && capability.interruptionPolicy !== 'client_two_stage'
        && capability.interruptionPolicy !== 'provider_immediate')) {
      return null;
    }
    return Object.freeze({
      allowsGlobalStart: capability.allowsGlobalStart,
      controlSessionScope: capability.controlSessionScope,
      requiresVoiceAgentFeature: capability.requiresVoiceAgentFeature,
      bargeInEnabled: capability.bargeInEnabled && typeof adapter?.bargeIn === 'function',
      ...(capability.canUseBrowserTools === true ? { canUseBrowserTools: true } : {}),
      cancelResponse: capability.cancelResponse === 'immediate' ? 'immediate' : 'unsupported',
      ...(capability.holdToTalk === true ? { holdToTalk: true } : {}),
      ...(capability.textReplies === true ? { textReplies: true } : {}),
      ...(capability.interruptionPolicy !== undefined
        ? { interruptionPolicy: capability.interruptionPolicy }
        : {}),
      ...(capability.agentRuntime !== undefined
        ? {
            agentRuntime: Object.freeze({
              pluginId: capability.agentRuntime.pluginId.trim(),
              localId: capability.agentRuntime.localId.trim(),
            }),
          }
        : {}),
    });
  } catch {
    return null;
  }
}

/**
 * Whether the adapter's conversation is an executable Voice conversation that a deliberate New can
 * replace at this target. Exact Agent runtimes consume their binding owner's capability;
 * Local Voice agents own a separate carrier. Direct media has no conversation of its own.
 */
export function canVoiceAdapterStartNewConversation(
  capabilities: VoiceAdapterSurfaceCapabilities | null,
  scope: 'global' | 'session',
): boolean {
  if (capabilities?.requiresVoiceAgentFeature === true) return true;
  return capabilities?.agentRuntime !== undefined && canAgentRealtimeVoiceStartNewConversation(scope);
}

/** Sole fail-closed projection for adapter-owned context delivery semantics. */
export function resolveVoiceAdapterContextChannel(
  adapterId: VoiceAdapterId,
  voiceSettings: unknown,
): VoiceAdapterContextChannel | null {
  const adapter = getVoiceAdapterRegistry().get(adapterId);
  if (!adapter?.resolveContextChannel) return null;
  try {
    const channel = adapter.resolveContextChannel(voiceSettings);
    if (!channel
      || typeof channel.sendContextualUpdate !== 'function'
      || typeof channel.sendTextMessage !== 'function'
      || (channel.canReceiveAutomaticSessionUpdates !== undefined && typeof channel.canReceiveAutomaticSessionUpdates !== 'function')
      || (channel.announceAssistantText !== undefined && typeof channel.announceAssistantText !== 'function')) {
      return null;
    }
    return Object.freeze({
      // Fail closed: an adapter that does not name its execution-owned context
      // authority gets the narrow scope, never Happier-authored session text.
      hostAuthoredContext: channel.hostAuthoredContext === 'session_context'
        ? 'session_context'
        : 'current_ui_only',
      sendContextualUpdate: channel.sendContextualUpdate,
      ...(channel.canReceiveAutomaticSessionUpdates
        ? { canReceiveAutomaticSessionUpdates: channel.canReceiveAutomaticSessionUpdates } : {}),
      sendTextMessage: channel.sendTextMessage,
      ...(channel.announceAssistantText ? { announceAssistantText: channel.announceAssistantText } : {}),
    });
  } catch {
    return null;
  }
}

/** Provider-neutral action dispatch. Unknown adapters/actions fail closed. */
export async function performVoiceAdapterRuntimeAction(
  adapterId: VoiceAdapterId,
  actionId: string,
): Promise<VoiceAdapterRuntimeActionResult> {
  const adapter = getVoiceAdapterRegistry().get(adapterId);
  const normalizedActionId = normalizeNonEmptyString(actionId);
  if (!adapter?.performRuntimeAction || normalizedActionId === null) return { status: 'unsupported' };
  try {
    const result = await adapter.performRuntimeAction(normalizedActionId);
    if (result?.status === 'completed' || result?.status === 'unsupported') return result;
    if (result?.status === 'failed' && normalizeNonEmptyString(result.code)) return result;
    return { status: 'failed', code: 'voice_runtime_action_invalid_result' };
  } catch {
    return { status: 'failed', code: 'voice_runtime_action_failed' };
  }
}

export function resetVoiceAdapterRegistryForTests(): void {
  controllers = [];
  rebuildControllers();
}
