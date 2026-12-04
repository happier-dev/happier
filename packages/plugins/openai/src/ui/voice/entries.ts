export const VOICE_PROVIDER_PRESENTATIONS = Object.freeze([
  Object.freeze({
    providerId: 'happier.voice.openai/realtime-openai',
    settingsSectionId: 'voice.provider.realtime_openai',
    selectionOptions: [{
      id: 'byo', modeId: 'byo', order: 21,
      titleKey: 'settingsVoice.mode.openaiRealtime',
      subtitleKey: 'settingsVoice.mode.openaiRealtimeSubtitle',
      configPatch: { billingMode: 'byo' },
    }, {
      id: 'custom', modeId: 'custom', order: 23,
      titleKey: 'settingsVoice.mode.openaiRealtimeCustom',
      subtitleKey: 'settingsVoice.mode.openaiRealtimeCustomSubtitle',
      configPatch: { billingMode: 'custom' },
    }],
  }),
]);
