import * as React from 'react';
import { View } from 'react-native';

import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { ItemList } from '@/components/ui/lists/ItemList';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { useScrollRectIntoViewRegistry } from '@/components/ui/scroll/useScrollRectIntoView';
import { t } from '@/text';
import { BundledConversationSettingsSection } from '@/voice/settings/panels/BundledConversationSettingsSection';
import { LocalConversationSection } from '@/voice/settings/panels/LocalConversationSection';
import { VoiceConversationStartSection } from '@/voice/settings/panels/VoiceConversationStartSection';
import { VoiceExecutionMachineSection } from '@/voice/settings/panels/VoiceExecutionMachineSection';
import { VoiceConversationLanguageSection } from '@/voice/settings/panels/VoiceConversationLanguageSection';
import { DaemonVoiceModelCatalogProvider } from '@/voice/settings/panels/modelCatalog/DaemonVoiceModelCatalogContext';
import { VoiceVisualSettingsSection } from '@/voice/settings/panels/VoiceVisualSettingsSection';
import { VoiceDuringConversationSection, VoiceProviderSection } from '@/voice/settings/panels/VoiceProviderSection';
import {
  resolveVoiceSettingsRecoveryTarget,
  resolveVoiceSettingsRouteFocus,
} from '@/voice/settings/voiceSettingsRouteFocus';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';
import type { VoiceRoleReadiness } from '@/voice/registry/readiness';
import { useVoiceSettingsReadinessInputs } from '@/voice/settings/useVoiceSettingsReadinessInputs';
import { useVoiceProviderSettingsRecovery } from '@/voice/settings/panels/realtime/VoiceProviderSettingsActions';

export function VoiceConversationsSettingsScreen() {
  const routeParams = useLocalSearchParams<{ focus?: string | string[] }>();
  const router = useRouter();
  const routeFocus = resolveVoiceSettingsRouteFocus(routeParams.focus);
  const focusRegistry = useScrollRectIntoViewRegistry({
    activeKey: routeFocus,
    alignment: 'center',
    animated: false,
    once: true,
  });
  const providerSectionRef = React.useRef<View>(null);
  const onProviderSectionLayout = React.useMemo(
    () => focusRegistry.registerItemLayout('provider', providerSectionRef),
    [focusRegistry.registerItemLayout],
  );
  const localSectionRef = React.useRef<View>(null);
  const onLocalSectionLayout = React.useMemo(
    () => focusRegistry.registerItemLayout('local', localSectionRef),
    [focusRegistry.registerItemLayout],
  );
  const [voice, setVoice] = useVoiceSettingsMutable();
  const recoverProviderSettings = useVoiceProviderSettingsRecovery(voice);
  const focusRecovery = React.useCallback((action: VoiceRoleReadiness['recoveryAction'], role?: VoiceRoleReadiness['role']) => {
    if (recoverProviderSettings(action)) return;
    const target = resolveVoiceSettingsRecoveryTarget(action, voice.providerId, role);
    if (typeof target === 'string') router.push(target);
    // A target on this page focuses it in place; another page (the Voice machine lives in Advanced) is pushed.
    else if (target && target.pathname !== SETTINGS_ROUTES.voiceConversations) router.push(target);
    else if (target) router.setParams(target.params ?? {});
  }, [recoverProviderSettings, router, voice.providerId]);
  const {
    happierVoiceSupported,
    hostedVoiceUnavailableCause,
    executionMachine,
    daemonModelCatalog,
    localAvailability,
    daemonRouteDiagnosticReason,
  } = useVoiceSettingsReadinessInputs(voice, { purpose: 'conversation', probeMachine: true });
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
          <SettingsPageHeader description={t('settingsVoice.pages.conversations.description')} />
          <View
            testID="settings.voice.section.provider"
            ref={providerSectionRef}
            onLayout={onProviderSectionLayout}
          >
            <VoiceProviderSection
              voice={voice}
              setVoice={setVoice}
              happierVoiceSupported={happierVoiceSupported}
              hostedVoiceUnavailableCause={hostedVoiceUnavailableCause}
              localAvailability={localAvailability}
              executionMachineId={executionMachine.machineId}
              executionMachineSelectedId={executionMachine.selectedMachineId}
              executionMachineSelectionKind={executionMachine.selectionKind}
              popoverBoundaryRef={popoverBoundaryRef}
              onRecoveryAction={focusRecovery}
              // Your own stack opens inside its mode row (lab v12); the focus registry still finds it as "local".
              localStack={(
                <View testID="settings.voice.section.local" ref={localSectionRef} onLayout={onLocalSectionLayout}>
                  <LocalConversationSection
                    voice={voice}
                    setVoice={setVoice}
                    popoverBoundaryRef={popoverBoundaryRef}
                    daemonRouteDiagnosticReason={daemonRouteDiagnosticReason}
                  />
                </View>
              )}
              // One Account section: Pay with leads the service's own account group.
              renderServiceSettings={(accountLead) => (
                <BundledConversationSettingsSection
                  voice={voice}
                  popoverBoundaryRef={popoverBoundaryRef}
                  accountLead={accountLead}
                />
              )}
            />
          </View>
          {/* An External Realtime service that runs through a machine names it in place (lab v12: no header chip). */}
          <VoiceExecutionMachineSection voice={voice} intent="conversations" presentation="inline" />
          {/* VI-LIFE: what Start does belongs to every Voice that keeps a conversation, not to Your own stack only. */}
          <VoiceConversationStartSection voice={voice} setVoice={setVoice} popoverBoundaryRef={popoverBoundaryRef} />
          {/* Lab C1/C2: Language follows the service (and a realtime service's own fields), before Hear. */}
          <VoiceConversationLanguageSection voice={voice} setVoice={setVoice} popoverBoundaryRef={popoverBoundaryRef} />
          <VoiceDuringConversationSection voice={voice} setVoice={setVoice} />
          <VoiceVisualSettingsSection voice={voice} popoverBoundaryRef={popoverBoundaryRef} />
        </ItemList>
      </DaemonVoiceModelCatalogProvider>
    </View>
  );
}
