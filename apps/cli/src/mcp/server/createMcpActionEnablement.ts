import type { ActionEnablementReader } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import type { VoiceActionTransport } from '@happier-dev/protocol/actions/actionSpecs';
import type { ExternalActionRequesterInvocationBaseV1 } from '@happier-dev/protocol/sessions/creation/externalActionRequesterInvocationBaseV1';

import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';

import { agentHasNativeTaskWorkStateSource } from '@/agent/prompting/coding/providerPromptBehaviorRegistry';

import type { HappyMcpSessionClient } from '../startHappyServer';
import {
  createMcpActionEnablementCoreWithServerFeatureAvailability,
  type CreateMcpActionEnablementWithServerFeatureAvailabilityParams,
} from './createMcpActionEnablementCore';

export {
  createMcpActionEnablement,
  createMcpActionSettingsProvider,
  type McpActionSettingsProvider,
} from './createMcpActionEnablementCore';

/** The answering App is reached through the admitted host Voice Run's daemon route. */
export function resolveMcpVoiceActionTransport(
  invocation: ExternalActionRequesterInvocationBaseV1 | undefined,
  env: NodeJS.ProcessEnv,
): VoiceActionTransport {
  return invocation?.surface === 'voice' && invocation.caller.kind === 'host'
    && env[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]
    ? 'mounted_client' : 'named_only';
}

/**
 * Compose the shared Actions policy with the current Session runtime's exact
 * Home feature projection. Server-backed Session Actions must not be exposed
 * without an authenticated runtime and their owning feature bit. Effect-time
 * access and currentness remain owned by each Action adapter.
 */
export function createMcpActionEnablementWithServerFeatureAvailability(
  params: CreateMcpActionEnablementWithServerFeatureAvailabilityParams,
): ActionEnablementReader {
  return createMcpActionEnablementCoreWithServerFeatureAvailability({
    ...params,
    hasNativeTaskWorkStateSource: agentHasNativeTaskWorkStateSource,
  });
}

export function isSessionWakeControlAvailable(client: HappyMcpSessionClient): boolean {
  if (!client.sessionWakeControl) return false;
  const caller = client.getAgentStartRunCaller?.();
  return !(caller && 'callingRunId' in caller)
    && !client.getSessionActionConfirmationBinding?.()?.run;
}
