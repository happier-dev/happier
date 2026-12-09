import { Platform } from 'react-native';

export const openAiProviderFetch: typeof globalThis.fetch = async (input, init) => {
  if (Platform.OS === 'web') return globalThis.fetch(input, init);
  // The CommonJS evaluator resolves this exact module through the host's lazy map.
  const { fetch } = require('expo/fetch') as { fetch: typeof globalThis.fetch };
  return fetch(input, init);
};
