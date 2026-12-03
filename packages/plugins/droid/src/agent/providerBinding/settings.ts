export const DROID_PROVIDER_SECRET_ENV = 'HAPPIER_DROID_PROVIDER_API_KEY';
export const DROID_NATIVE_AUTH_ENV_KEY = 'FACTORY_API_KEY';

export function droidSettingsCommandArgs(settingsPath: string): readonly string[] {
  return ['--settings', settingsPath];
}

export function droidProviderModelDisplayName(modelId: string): string {
  return `Happier provider: ${modelId}`;
}

/** Native Factory customModels config for the selected Connected Account. */
export function buildDroidModelSettings(input: Readonly<{
  modelId: string;
  baseUrl: string;
  provider: 'openai' | 'generic-chat-completion-api' | 'anthropic';
}>): string {
  // Public strings are data. Only the adapter-authored apiKey reference may
  // invoke Factory's native environment interpolation.
  if ([input.modelId, input.baseUrl].some(value => value.includes('${'))) {
    throw new Error('Droid Provider data cannot contain native environment substitution');
  }
  return `${JSON.stringify({ customModels: [{
    model: input.modelId,
    displayName: droidProviderModelDisplayName(input.modelId),
    baseUrl: input.baseUrl,
    provider: input.provider,
    apiKey: `\${${DROID_PROVIDER_SECRET_ENV}}`,
  }] }, null, 2)}\n`;
}
