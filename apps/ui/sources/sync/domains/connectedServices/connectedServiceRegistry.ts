import type { ConnectedServiceId } from '@happier-dev/protocol';

import type { TranslationKeyNoParams } from '@/text/i18n';

import { buildGithubPersonalAccessTokenUrl } from './github/buildGithubPersonalAccessTokenUrl';

export type ConnectedServiceTokenCopy = Readonly<{
  actionTitleKey: TranslationKeyNoParams;
  actionSubtitleKey: TranslationKeyNoParams;
  promptTitleKey: TranslationKeyNoParams;
  promptBodyKey: TranslationKeyNoParams;
  promptPlaceholderKey: TranslationKeyNoParams;
}>;

export type ConnectedServiceRegistryEntry = Readonly<{
  serviceId: ConnectedServiceId;
  connectCommand: string;
  supportsOauth: boolean;
  /**
   * Optional list of OAuth "add profile" surface modes this service wants to expose
   * explicitly in the service detail Actions group.
   *
   * When omitted or length <= 1, the UI uses the generic "Add OAuth profile" action.
   */
  oauthAddActionModes?: ReadonlyArray<'device' | 'paste' | 'browser'>;
  oauthAddActionTitleKey?: 'connectedServices.detail.signInWithGoogle';
  supportsToken?: boolean;
  tokenKind?: 'access-token' | 'api-key' | 'setup-token';
  tokenCopy?: ConnectedServiceTokenCopy;
  tokenSetupUrl?: string;
}>;

export const CONNECTED_SERVICES_REGISTRY: readonly ConnectedServiceRegistryEntry[] = Object.freeze([
  {
    serviceId: 'claude-subscription',
    connectCommand: 'happier connect claude',
    supportsOauth: true,
    oauthAddActionModes: ['paste', 'browser'],
    supportsToken: true,
    tokenKind: 'setup-token',
    tokenCopy: {
      actionTitleKey: 'connectedServices.detail.connectSetupTokenTitle',
      actionSubtitleKey: 'connectedServices.detail.connectSetupTokenSubtitle',
      promptTitleKey: 'connectedServices.detail.prompts.setupTokenTitle',
      promptBodyKey: 'connectedServices.detail.prompts.setupTokenBody',
      promptPlaceholderKey: 'connectedServices.detail.prompts.setupTokenPlaceholder',
    },
  },
  {
    serviceId: 'openai-codex',
    connectCommand: 'happier connect codex',
    supportsOauth: true,
    oauthAddActionModes: ['device', 'paste', 'browser'],
  },
  {
    serviceId: 'openai',
    connectCommand: 'happier connect codex --api-key',
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'api-key',
    tokenCopy: {
      actionTitleKey: 'connectedServices.detail.connectApiKeyTitle',
      actionSubtitleKey: 'connectedServices.detail.connectOpenAiApiKeySubtitle',
      promptTitleKey: 'connectedServices.detail.prompts.apiKeyTitle',
      promptBodyKey: 'connectedServices.detail.prompts.openAiApiKeyBody',
      promptPlaceholderKey: 'connectedServices.detail.prompts.openAiApiKeyPlaceholder',
    },
  },
  {
    serviceId: 'anthropic',
    connectCommand: 'happier connect claude --api-key',
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'api-key',
    tokenCopy: {
      actionTitleKey: 'connectedServices.detail.connectApiKeyTitle',
      actionSubtitleKey: 'connectedServices.detail.connectApiKeySubtitle',
      promptTitleKey: 'connectedServices.detail.prompts.apiKeyTitle',
      promptBodyKey: 'connectedServices.detail.prompts.apiKeyBody',
      promptPlaceholderKey: 'connectedServices.detail.prompts.apiKeyPlaceholder',
    },
  },
  {
    serviceId: 'gemini',
    connectCommand: 'happier connect gemini',
    supportsOauth: true,
    oauthAddActionModes: ['paste', 'browser'],
  },
  {
    serviceId: 'antigravity',
    connectCommand: 'happier connect antigravity',
    supportsOauth: true,
    oauthAddActionModes: ['paste'],
    oauthAddActionTitleKey: 'connectedServices.detail.signInWithGoogle',
    supportsToken: false,
  },
  {
    serviceId: 'github',
    connectCommand: 'happier connect github --token',
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'access-token',
    tokenCopy: {
      actionTitleKey: 'connectedServices.detail.connectAccessTokenTitle',
      actionSubtitleKey: 'connectedServices.detail.connectAccessTokenSubtitle',
      promptTitleKey: 'connectedServices.detail.prompts.accessTokenTitle',
      promptBodyKey: 'connectedServices.detail.prompts.accessTokenBody',
      promptPlaceholderKey: 'connectedServices.detail.prompts.accessTokenPlaceholder',
    },
    tokenSetupUrl: buildGithubPersonalAccessTokenUrl(),
  },
]);

export function getConnectedServiceRegistryEntry(serviceId: ConnectedServiceId): ConnectedServiceRegistryEntry {
  const entry = CONNECTED_SERVICES_REGISTRY.find((s) => s.serviceId === serviceId);
  if (entry) return entry;
  return {
    serviceId,
    connectCommand: `happier connect ${serviceId}`,
    supportsOauth: false,
    oauthAddActionModes: [],
    supportsToken: false,
  };
}
