import { defineUiSurface, ErrorState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { SOCIAL_POSTS_PAGE } from '../actionIds.js';
import type { SocialAccountFacts } from './model.js';
import { renderNetworkMark } from './posts/postWords.js';
import { SOCIAL_DEVELOPER_PORTALS, SocialSettingsPage } from './settings/SocialSettingsPage.js';
import { NATIVE_PROVIDERS, readScheduledAttention, readSettingsAccounts, socialRef, useSocialRead } from './surfaceData.js';

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SocialSettingsSurface({ hostApi }) {
  const t = usePluginTranslation();
  const [accountsRead, reloadAccounts] = useSocialRead(hostApi, readSettingsAccounts);
  const settings = accountsRead?.status === 'fulfilled' ? accountsRead.value : undefined;
  const accountsFailed = accountsRead?.status === 'rejected' || settings?.accounts.status === 'rejected';
  // Scheduled posts belong to accounts, so with none there is nothing to count and nothing on a Machine to ask.
  const hasAccounts = settings?.accounts.status === 'fulfilled' && settings.accounts.value.length > 0;
  const [attentionRead, reloadAttention] = useSocialRead(hostApi, hasAccounts ? readScheduledAttention : null);
  const retryFailedReads = () => {
    if (accountsFailed) reloadAccounts();
    if (attentionRead?.status === 'rejected') reloadAttention();
  };
  const openAccount = ({ network, id, service }: SocialAccountFacts) =>
    hostApi.openConnectedAccounts({ service: service ?? socialRef(network), accountId: id }).then(reloadAccounts);
  return (
    <SocialSettingsPage
      notice={accountsFailed || attentionRead?.status === 'rejected'
        ? <ErrorState layout="line" title={t('plugins.social.settings.readFailed', 'Some Social details could not be loaded')} onRetry={retryFailedReads} /> : null}
      accounts={settings?.accounts.status === 'fulfilled' ? settings.accounts.value : []}
      providers={settings?.providers ?? NATIVE_PROVIDERS}
      needsYou={attentionRead?.status === 'fulfilled' ? attentionRead.value : 0}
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
