import { useCallback } from 'react';
import { usePluginBrandDisplayNameResolver, useSurfaceContext } from '@happier-dev/plugin-ui';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/channels-protocol/v1';

/** The admitted provider descriptor for one plugin, read from the Channels core's provider point. */
function useAdmittedProviderDescriptor(): (pluginId: string) => Readonly<Record<string, unknown>> | undefined {
  const { targetedContributions } = useSurfaceContext();
  return useCallback((pluginId: string) => {
    const point = targetedContributions?.target.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
      ? targetedContributions.points.find((entry) => entry.pointId === CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1)
      : undefined;
    const protocol = point?.protocols.find((entry) => (
      entry.protocol.id === CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1
      && entry.protocol.version === CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1
    ));
    const descriptor = protocol?.contributions.find((entry) => entry.contributor.pluginId === pluginId)?.descriptor;
    // The host already admitted this descriptor; only narrow the public JSON carrier here.
    return descriptor !== null && typeof descriptor === 'object' && !Array.isArray(descriptor) ? descriptor : undefined;
  }, [targetedContributions]);
}

/** All Channels surfaces use the host's admitted provider presentation. */
export function useConversationProviderDisplayNameResolver(): (pluginId: string | undefined) => string | undefined {
  const readDescriptor = useAdmittedProviderDescriptor();
  const resolveBrandName = usePluginBrandDisplayNameResolver();
  return useCallback((pluginId: string | undefined): string | undefined => {
    if (pluginId === undefined) return undefined;
    const displayName = readDescriptor(pluginId)?.displayName;
    if (typeof displayName === 'string') return displayName;
    return resolveBrandName(pluginId);
  }, [readDescriptor, resolveBrandName]);
}

/** The provider's own line about what it connects and what a person needs first, when it declares one. */
export function useConversationProviderDescriptionResolver(): (pluginId: string) => string | undefined {
  const readDescriptor = useAdmittedProviderDescriptor();
  return useCallback((pluginId: string) => {
    const description = readDescriptor(pluginId)?.description;
    return typeof description === 'string' ? description : undefined;
  }, [readDescriptor]);
}

export function useConversationProviderDisplayName(pluginId: string | undefined): string | undefined {
  return useConversationProviderDisplayNameResolver()(pluginId);
}
