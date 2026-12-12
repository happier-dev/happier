import type { ActionEnablementReader } from '@happier-dev/protocol/actions/actionSurfaceAvailability';

import { agentHasNativeTaskWorkStateSource } from '@/agent/prompting/coding/providerPromptBehaviorRegistry';
import {
  createMcpActionEnablementCoreWithServerFeatureAvailability,
  type CreateMcpActionEnablementWithServerFeatureAvailabilityParams,
} from './createMcpActionEnablementCore';

export {
  createMcpActionEnablement,
  createMcpActionSettingsProvider,
  type McpActionSettingsProvider,
} from './createMcpActionEnablementCore';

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
