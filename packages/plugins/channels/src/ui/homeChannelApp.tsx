import * as React from 'react';
import {
  Banner,
  Button,
  FlowSheet,
  Form,
  HappierRadioChoiceList,
  Item,
  ItemGroup,
  ModalCardFooterActions,
  Stack,
  Status,
  Text,
  usePluginTheme,
} from '@happier-dev/plugin-ui';
import type { PluginUiHomeChannelAppPlace, PluginUiHomeChannelApps } from '@happier-dev/plugin-ui/advanced';
import type { Translate } from './conversationRows.js';

/** How adding this Home's app is going: approve it in the provider's window, or why that didn't work. */
export function HomeChannelAppProgress(props: Readonly<{
  progress: PluginUiHomeChannelApps['progress'];
  providerName: string;
  /** Approved for one channel or person, not a whole workspace. */
  forPlace: boolean;
  t: Translate;
}>): React.ReactElement | null {
  const { progress, t } = props;
  const values = { provider: props.providerName };
  if (progress.kind === 'approving') {
    return (
      <Status
        testID="channels-home-app-approving"
        tone="secondary"
        label={t('plugins.channels.surface.homeAppApproving', 'Approve it in the {provider} window that opened. You’ll continue there.', values)}
      />
    );
  }
  if (progress.kind === 'finishing' || progress.kind === 'added') {
    return (
      <Status
        testID="channels-home-app-finishing"
        tone="secondary"
        pulsing
        label={t('plugins.channels.surface.homeAppFinishing', 'Finishing {provider}…', values)}
      />
    );
  }
  if (progress.kind !== 'failed') return null;
  const reason = progress.code === 'access_denied'
    ? t('plugins.channels.surface.homeAppCancelled', 'It was cancelled in {provider}. Nothing changed.', values)
    : progress.code === 'always_on_required'
      ? t('plugins.channels.surface.homeAppNeedsAlwaysOn', 'This Home’s app needs Always-On. You can still connect {provider} with your own app.', values)
      : progress.code === 'installation_conflict'
        ? props.forPlace
          ? t('plugins.channels.surface.homeAppPlaceConflict', 'The approval expired, you’re not an administrator of that server, or someone else on this Home already connected it. Try again, or use your own app.', values)
          : t('plugins.channels.surface.homeAppConflict', 'The approval expired or was already used, or someone else on this Home already connected that workspace. Try again, or use your own app.', values)
        : progress.reason ?? t('plugins.channels.surface.homeAppFailed', 'Try again, or connect {provider} with your own app.', values);
  return (
    <Banner
      testID="channels-home-app-failed"
      tone="warning"
      title={t('plugins.channels.surface.homeAppFailedTitle', '{provider} isn’t connected yet', values)}
      description={reason}
      action={progress.retry ? <Button testID="channels-home-app-retry" variant="secondary"
        title={t('plugins.channels.surface.tryAgain', 'Try again')} onPress={progress.retry} /> : undefined}
    />
  );
}

/** Where this Home's bot should answer: one channel, by its link, or direct messages with the person asking. */
export function HomeChannelAppPlaceSheet(props: Readonly<{
  open: boolean;
  providerName: string;
  readPlaceLink: PluginUiHomeChannelApps['readPlaceLink'];
  onClose: () => void;
  onContinue: (place: PluginUiHomeChannelAppPlace) => void;
  t: Translate;
}>): React.ReactElement {
  const { t } = props;
  const theme = usePluginTheme();
  const [kind, setKind] = React.useState<PluginUiHomeChannelAppPlace['kind']>('guildChannel');
  const [link, setLink] = React.useState('');
  const values = { provider: props.providerName };
  const place = kind === 'directMessage' ? { kind } as const : props.readPlaceLink(link);
  const placeLabel = t('plugins.channels.surface.homeAppPlaceTitle', 'Where should it answer?');
  return (
    <FlowSheet
      testID="channels-home-app-place-sheet"
      open={props.open}
      onOpenChange={(open) => { if (!open) props.onClose(); }}
      title={t('plugins.channels.surface.homeAppPlaceSheetTitle', 'Connect {provider}', values)}
      subtitle={placeLabel}
      footer={(
        <ModalCardFooterActions
          cancel={{ onPress: props.onClose, testID: 'channels-home-app-place-cancel' }}
          cancelLabel={t('plugins.channels.surface.cancel', 'Cancel')}
        >
          <Button
            testID="channels-home-app-place-continue"
            title={t('plugins.channels.surface.connectAppContinue', 'Continue')}
            disabled={place === null}
            onPress={() => { if (place !== null) props.onContinue(place); }}
          />
        </ModalCardFooterActions>
      )}
    >
      <Stack gap="medium">
        <HappierRadioChoiceList
          options={[
            {
              id: 'guildChannel',
              title: t('plugins.channels.surface.homeAppPlaceChannel', 'One channel'),
              description: t('plugins.channels.surface.homeAppPlaceChannelDescription', 'You need to be an administrator of its server.'),
              testID: 'channels-home-app-place-channel',
            },
            {
              id: 'directMessage',
              title: t('plugins.channels.surface.homeAppPlaceDirect', 'Direct messages'),
              description: t('plugins.channels.surface.homeAppPlaceDirectDescription', 'Only you, in a private chat with the bot.'),
              testID: 'channels-home-app-place-direct',
            },
          ]}
          value={kind}
          onChange={(next) => setKind(next === 'directMessage' ? 'directMessage' : 'guildChannel')}
          accessibilityLabel={placeLabel}
          theme={theme}
          presentation="rows"
        />
        {kind === 'directMessage' ? null : (
          <ItemGroup>
            <Item
              title={t('plugins.channels.surface.homeAppPlaceLink', 'Channel link')}
              subtitle={t('plugins.channels.surface.homeAppPlaceLinkHelp', 'In {provider}, open the channel’s menu and choose Copy Link.', values)}
              accessoryBelow
              accessoryOutsidePressable
              accessory={(
                <Form.TextField
                  testID="channels-home-app-place-link"
                  presentation="field"
                  label={t('plugins.channels.surface.homeAppPlaceLink', 'Channel link')}
                  value={link}
                  keyboardType="url"
                  {...(link.trim() && place === null
                    ? { error: t('plugins.channels.surface.homeAppPlaceLinkInvalid', 'This isn’t a link to a {provider} channel.', values) } : {})}
                  onChange={setLink}
                />
              )}
            />
          </ItemGroup>
        )}
        <Text
          tone="secondary"
          value={t('plugins.channels.surface.homeAppPlaceNote', 'Messages and replies pass through this Home in readable form. Starting Workflows from {provider} events needs your own app.', values)}
        />
      </Stack>
    </FlowSheet>
  );
}
