import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { VOICE_PROVIDER_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { usePluginUiProjectionCurrentness, type PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';

/** Presented provider choices acquire declarations, independently of executable demand. */
export function useVoiceProviderDeclarationDemand(enabled = true): PluginUiProjectionCurrentness {
  const presented = useLayoutPresentationActive();
  const machineId = useVoiceExecutionMachineId();
  const scope = useAccountSettingsScope();
  return usePluginUiProjectionCurrentness({
    machineId,
    serverId: scope?.serverId,
    enabled: enabled && presented,
    sections: VOICE_PROVIDER_PROJECTION_SECTIONS,
  });
}
