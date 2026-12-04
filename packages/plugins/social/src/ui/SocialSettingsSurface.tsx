import { defineUiSurface, ErrorState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { SOCIAL_POSTS_PAGE } from '../actionIds.js';
import { countSocialNeedsYou, type SocialAccountFacts } from './model.js';
import { renderNetworkMark } from './posts/postWords.js';
import { SocialSettingsPage } from './settings/SocialSettingsPage.js';
import { socialRef, useSocialData } from './surfaceData.js';

const developerPortal = {
  x: 'https://console.x.com/',
  linkedin: 'https://www.linkedin.com/developers/apps',
};

export const renderSurface = defineUiSurface(function SocialSettingsSurface({ hostApi }) {
  const t = usePluginTranslation();
  const { accounts, queue, accountsRead, historyRead, retryFailedReads, reloadAccounts } = useSocialData(hostApi);
  const openAccount = ({ network, id, service }: SocialAccountFacts) =>
    hostApi.openConnectedAccounts({ service: service ?? socialRef(network), accountId: id }).then(reloadAccounts);
  return <>
    {accountsRead?.status === 'rejected' || historyRead?.status === 'rejected'
      ? <ErrorState layout="line" title={t('plugins.social.settings.readFailed', 'Some Social details could not be loaded')} onRetry={retryFailedReads} /> : null}
    <SocialSettingsPage
      accounts={accounts}
      needsYou={countSocialNeedsYou(queue)}
      networkMark={renderNetworkMark}
      intents={{
        connect: network => hostApi.openConnectedAccounts({ service: socialRef(network) }).then(reloadAccounts),
        reconnect: openAccount,
        manage: openAccount,
        openDeveloperPortal: network => hostApi.executeAction('links.openExternal', { url: developerPortal[network] }),
        copy: text => hostApi.writeClipboard(text),
        openActionSettings: () => hostApi.executeAction('workspace.tabs.open', { href: '/settings/actions' }),
        openPosts: () => hostApi.openSurface(socialRef(SOCIAL_POSTS_PAGE)),
      }}
    />
  </>;
});

export default renderSurface;
