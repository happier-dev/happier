import { useMemo } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { Action, defineUiSurface, ErrorState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import { SOCIAL_POSTS_PAGE } from '../actionIds.js';
import type { SocialAccountFacts } from './model.js';
import { renderNetworkMark } from './posts/postWords.js';
import { SOCIAL_DEVELOPER_PORTALS, SocialSettingsPage } from './settings/SocialSettingsPage.js';
import { NATIVE_PROVIDERS, projectConnectedSocialAccounts, readConnectedAccounts, readProviders, readScheduledAttention, socialRef, useSocialRead } from './surfaceData.js';

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SocialSettingsSurface({ hostApi }) {
  const t = usePluginTranslation();
  const [accountsRead, reloadAccounts] = useSocialRead(hostApi, readConnectedAccounts);
  const [providersRead] = useSocialRead(hostApi, readProviders);
  const providers = providersRead?.status === 'fulfilled' ? providersRead.value : NATIVE_PROVIDERS;
  const accounts = useMemo(() => accountsRead?.status === 'fulfilled'
    ? projectConnectedSocialAccounts(accountsRead.value, providers)
    : [], [accountsRead, providers]);
  const accountsFailed = accountsRead?.status === 'rejected';
  const [attentionRead, reloadAttention] = useSocialRead(hostApi, readScheduledAttention);
  const attentionRecovery = useMemo(() => {
    const error = attentionRead?.status === 'rejected' ? attentionRead.reason : undefined;
    return isPluginError(error) && error.remediation?.kind === 'openSettings'
      ? projectPluginActionRejectionV1(error, t) : null;
  }, [attentionRead, t]);
  const attentionFailed = attentionRead?.status === 'rejected' && attentionRecovery === null;
  const readFailed = accountsFailed || attentionFailed;
  const retryFailedReads = () => {
    if (accountsFailed) reloadAccounts();
    if (attentionFailed) reloadAttention();
  };
  const openAccount = ({ network, id, service }: SocialAccountFacts) =>
    hostApi.openConnectedAccounts({ service: service ?? socialRef(network), accountId: id }).then(reloadAccounts);
  return (
    <SocialSettingsPage
      notice={readFailed || attentionRecovery ? <>
        {readFailed
          ? <ErrorState layout="line" title={t('plugins.social.settings.readFailed', 'Some Social details could not be loaded')} onRetry={retryFailedReads} />
          : null}
        {attentionRecovery ? <Action.Failure execution={attentionRecovery} kind="unavailable" /> : null}
      </> : undefined}
      accountsStatus={accountsRead?.status ?? 'pending'}
      accounts={accounts}
      providers={providers}
      needsYou={attentionRead?.status === 'fulfilled' ? attentionRead.value ?? 0 : 0}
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
