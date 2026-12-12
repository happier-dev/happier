import { useMemo } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, ErrorState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS, SOCIAL_POSTS_PAGE } from '../actionIds.js';
import { nativeProviders } from '../providerRegistry.js';
import { countSocialNeedsYou, type SocialAccountFacts, type SocialProviderFacts } from './model.js';
import { renderNetworkMark } from './posts/postWords.js';
import { SOCIAL_DEVELOPER_PORTALS, SocialSettingsPage } from './settings/SocialSettingsPage.js';
import { socialRef, useSocialData, useSocialRead } from './surfaceData.js';

/** The built-in catalog `providers-list` starts from, shown until (or when) the Action cannot answer. */
const NATIVE_PROVIDERS: readonly SocialProviderFacts[] = nativeProviders.map(provider => ({ ...provider, service: socialRef(provider.id) }));

async function readProviders(host: PluginUiHostApi, signal: AbortSignal): Promise<readonly SocialProviderFacts[]> {
  const result = await host.executeAction(socialRef(SOCIAL_ACTIONS.providersList), {}, { signal, machineAvailability: 'current' });
  // The plugin's own Action: native descriptors plus each admitted contributor's, every one with its service.
  return result && typeof result === 'object' && 'providers' in result && Array.isArray(result.providers)
    ? result.providers as unknown as readonly SocialProviderFacts[] : NATIVE_PROVIDERS;
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SocialSettingsSurface({ hostApi }) {
  const t = usePluginTranslation();
  const { accounts, queue, accountsRead, historyRead, retryFailedReads, reloadAccounts } = useSocialData(hostApi);
  const [providersRead] = useSocialRead(hostApi, readProviders);
  const providers = useMemo(() => providersRead?.status === 'fulfilled' ? providersRead.value : NATIVE_PROVIDERS, [providersRead]);
  const openAccount = ({ network, id, service }: SocialAccountFacts) =>
    hostApi.openConnectedAccounts({ service: service ?? socialRef(network), accountId: id }).then(reloadAccounts);
  return (
    <SocialSettingsPage
      notice={accountsRead?.status === 'rejected' || historyRead?.status === 'rejected'
        ? <ErrorState layout="line" title={t('plugins.social.settings.readFailed', 'Some Social details could not be loaded')} onRetry={retryFailedReads} /> : null}
      accounts={accounts}
      providers={providers}
      needsYou={countSocialNeedsYou(queue)}
      networkMark={renderNetworkMark}
      intents={{
        connect: service => hostApi.openConnectedAccounts({ service }).then(reloadAccounts),
        reconnect: openAccount,
        manage: openAccount,
        openDeveloperPortal: network => {
          const url = SOCIAL_DEVELOPER_PORTALS[network];
          if (url) void hostApi.executeAction('links.openExternal', { url });
        },
        copy: text => hostApi.writeClipboard(text),
        openActionSettings: () => hostApi.executeAction('workspace.tabs.open', { href: '/settings/actions' }),
        openPosts: () => hostApi.openSurface(socialRef(SOCIAL_POSTS_PAGE)),
      }}
    />
  );
});

export default renderSurface;
