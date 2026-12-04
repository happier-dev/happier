export const VOICE_PROVIDER_PRESENTATIONS = Object.freeze([
  Object.freeze({
    providerId: 'happier.voice.openai/realtime-openai',
    settingsSectionId: 'voice.provider.realtime_openai',
    selectionOptions: [{
      id: 'happier',
      modeId: 'happier',
      order: 10,
      titleKey: 'settingsVoice.mode.happier',
      subtitleKey: 'settingsVoice.mode.happierSubtitle',
      configPatch: { billingMode: 'happier' },
    }, {
      id: 'byo', modeId: 'byo', order: 21,
      titleKey: 'settingsVoice.mode.openaiRealtime',
      subtitleKey: 'settingsVoice.mode.openaiRealtimeSubtitle',
      configPatch: { billingMode: 'byo' },
    }],
  }),
]);
