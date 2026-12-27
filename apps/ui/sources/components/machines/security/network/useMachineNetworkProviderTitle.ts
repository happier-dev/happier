import * as React from 'react';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import {
  resolveMachineNetworkProviderTitle,
  type MachineNetworkFacts,
  type MachineNetworkProviderTitle,
} from './networkSurface';

const TITLE_SECTIONS = ['familiesById.accessProviders', 'familiesById.pluginUi'] as const;

/** The open Network surface shares the Machine catalog's acquisition and translation owners. */
export function useMachineNetworkProviderTitle(input: Readonly<{
  serverId: string; machineId: string; enabled: boolean; facts: MachineNetworkFacts;
}>): MachineNetworkProviderTitle {
  // The first Join offers what this Machine's plugins declare, so an observed Machine's catalog is read.
  const { inputs } = useDaemonMergedProjectionInputs({ serverId: input.serverId, machineId: input.machineId,
    enabled: input.enabled && input.facts.observation !== null, sections: TITLE_SECTIONS });
  const locale = usePreferredLanguage();
  const pluginUiProjection = inputs?.pluginUiProjection;
  const localize = React.useMemo(() => createPluginLocalizedTextResolver({ projection: pluginUiProjection, locale }), [pluginUiProjection, locale]);
  const projection = inputs?.pluginProjectionV2;
  return React.useCallback(provider => resolveMachineNetworkProviderTitle(provider, projection, localize), [projection, localize]);
}
