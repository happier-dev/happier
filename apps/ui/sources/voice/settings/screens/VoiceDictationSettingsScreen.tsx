import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { ItemList } from '@/components/ui/lists/ItemList';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { t } from '@/text';
import { useScrollRectIntoViewRegistry } from '@/components/ui/scroll/useScrollRectIntoView';
import { DictationSettingsSection } from '@/voice/dictation/DictationSettingsSection';
import { DaemonVoiceModelCatalogProvider } from '@/voice/settings/panels/modelCatalog/DaemonVoiceModelCatalogContext';
import { useVoiceSettingsReadinessInputs } from '@/voice/settings/useVoiceSettingsReadinessInputs';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';
import {
  resolveVoiceSettingsRecoveryFocus,
  resolveVoiceSettingsRouteFocus,
  VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET,
} from '@/voice/settings/voiceSettingsRouteFocus';

export function VoiceDictationSettingsScreen() {
  const routeParams = useLocalSearchParams<{ focus?: string | string[] }>();
  const router = useRouter();
  const routeFocus = resolveVoiceSettingsRouteFocus(routeParams.focus);
  const focusRegistry = useScrollRectIntoViewRegistry({
    activeKey: routeFocus === 'local' ? 'provider' : routeFocus,
    alignment: 'center',
    animated: false,
    once: true,
  });
  const providerSectionRef = React.useRef<View>(null);
  const onProviderSectionLayout = React.useMemo(
    () => focusRegistry.registerItemLayout('provider', providerSectionRef),
    [focusRegistry.registerItemLayout],
  );
  const focusRecovery = React.useCallback((action: Parameters<typeof resolveVoiceSettingsRecoveryFocus>[0]) => {
    const focus = resolveVoiceSettingsRecoveryFocus(action);
    // The Voice machine is chosen beside "On a machine", or in Advanced when Auto picked it.
    if (focus === 'execution_machine') router.push(VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET);
    else if (focus) router.setParams({ focus: focus === 'local' ? 'provider' : focus });
  }, [router]);
  const [voice, setVoice] = useVoiceSettingsMutable();
  const { executionMachine, daemonModelCatalog, localAvailability, daemonRouteDiagnosticReason } =
    useVoiceSettingsReadinessInputs(voice, { purpose: 'dictation', probeMachine: true });
  const popoverBoundaryRef = React.useRef<any>(null);

  return (
    <View style={{ flex: 1 }} ref={popoverBoundaryRef}>
      <DaemonVoiceModelCatalogProvider value={daemonModelCatalog}>
        <ItemList
          ref={focusRegistry.scrollRef}
          onLayout={focusRegistry.onViewportLayout}
          onContentSizeChange={focusRegistry.onContentSizeChange}
          onScroll={focusRegistry.onScroll}
          scrollEventThrottle={16}
        >
          <SettingsPageHeader description={t('settingsVoice.pages.dictation.description')} />
          <View ref={providerSectionRef} onLayout={onProviderSectionLayout}>
            <DictationSettingsSection
              voice={voice}
              setVoice={setVoice}
              popoverBoundaryRef={popoverBoundaryRef}
              executionMachineId={executionMachine.machineId}
              executionMachineSelectionKind={executionMachine.selectionKind}
              localAvailability={localAvailability}
              daemonRouteDiagnosticReason={daemonRouteDiagnosticReason}
              onRecoveryAction={focusRecovery}
            />
          </View>
        </ItemList>
      </DaemonVoiceModelCatalogProvider>
    </View>
  );
}
