import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ConnectedServiceTokenCopy } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';

export const ConnectedServiceDetailActionsGroup = React.memo(function ConnectedServiceDetailActionsGroup(props: Readonly<{
  supportsOauth: boolean;
  oauthAddActionModes?: ReadonlyArray<'device' | 'paste' | 'browser'>;
  oauthAddActionTitle?: string;
  oauthPasteSubtitle?: string;
  tokenCopy?: ConnectedServiceTokenCopy;
  tokenSetupUrl?: string | null;
  onAddOauthProfile: (method: 'device' | 'paste' | 'browser' | null) => void;
  onImportNativeLogin?: () => void;
  onConnectToken: () => void;
  onOpenTokenSetupUrl: (url: string) => void;
}>) {
  const { theme } = useUnistyles();
  const oauthModes = props.oauthAddActionModes ?? [];
  const showExplicitOauthModes = oauthModes.length > 0;
  const singleOauthMode: 'device' | 'paste' | 'browser' | null = oauthModes[0] ?? null;
  const tokenSetupUrl = props.tokenSetupUrl ?? null;

  return (
    <ItemGroup title={t('connectedServices.detail.actionsGroupTitle')}>
      {props.onImportNativeLogin ? <Item
        testID="connected-services-action:import-native-login"
        title={t('connectedServices.importAccounts.title')}
        subtitle={t('connectedServices.importAccounts.actionDescription')}
        icon={<Icon name="download" size={20} color={theme.colors.accent.blue} />}
        onPress={props.onImportNativeLogin}
      /> : null}
      {props.tokenCopy ? (
        <Item
          testID="connected-services-action:connect-token"
          title={t(props.tokenCopy.actionTitleKey)}
          subtitle={t(props.tokenCopy.actionSubtitleKey)}
          icon={<Icon name="key" size={20} color={theme.colors.accent.blue} />}
          onPress={props.onConnectToken}
        />
      ) : null}
      {tokenSetupUrl ? (
        <Item
          testID="connected-services-action:open-github-token-template"
          title={t('connectedServices.detail.openGithubTokenTemplateTitle')}
          subtitle={t('connectedServices.detail.openGithubTokenTemplateSubtitle')}
          icon={<Icon name="arrow-square-out" size={20} color={theme.colors.accent.blue} />}
          onPress={() => props.onOpenTokenSetupUrl(tokenSetupUrl)}
        />
      ) : null}
      {props.supportsOauth ? (
        <>
          {showExplicitOauthModes ? (
            oauthModes.map((mode) => {
              const titleKey =
                mode === 'device'
                  ? t('connectedServices.detail.addOauthProfileDeviceTitle')
                  : mode === 'paste'
                    ? t('connectedServices.detail.addOauthProfilePasteTitle')
                    : t('connectedServices.detail.addOauthProfileBrowserTitle');
              const subtitleKey =
                mode === 'device'
                  ? t('connectedServices.detail.addOauthProfileDeviceSubtitle')
                  : mode === 'paste'
                    ? props.oauthPasteSubtitle ?? t('connectedServices.detail.addOauthProfilePasteSubtitle')
                    : t('connectedServices.detail.addOauthProfileBrowserSubtitle');
              return (
                <Item
                  key={`add-oauth:${mode}`}
                  testID={`connected-services-action:add-oauth-profile-${mode}`}
                  title={props.oauthAddActionTitle ?? titleKey}
                  subtitle={subtitleKey}
                  icon={<Icon name="plus-circle" size={20} color={theme.colors.accent.blue} />}
                  onPress={() => props.onAddOauthProfile(mode)}
                />
              );
            })
          ) : (
            <Item
              testID="connected-services-action:add-oauth-profile"
              title={props.oauthAddActionTitle ?? t('connectedServices.detail.addOauthProfileTitle')}
              subtitle={t('connectedServices.detail.addOauthProfileSubtitle')}
              icon={<Icon name="plus-circle" size={20} color={theme.colors.accent.blue} />}
              onPress={() => props.onAddOauthProfile(singleOauthMode)}
            />
          )}
        </>
      ) : null}
    </ItemGroup>
  );
});
