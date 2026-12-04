import { useState, type ReactElement, type ReactNode } from 'react';
import {
  Button,
  Icon,
  Item,
  ItemGroup,
  PageHeader,
  Row,
  Screen,
  Select,
  SetupSteps,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import type { SocialAccountFacts, SocialNetwork } from '../model.js';
import {
  accountTitle,
  networkName,
  type SocialTranslate,
} from '../posts/postWords.js';

/**
 * Every verb on Settings → Social goes to its owner: connecting, reconnecting and managing an account open the host's
 * Connected Accounts flow for that service (the host asks for and keeps every key and password; this page never
 * holds one), approval lives in Action settings, and the queue lives in Growth.
 */
export type SocialSettingsIntents = Readonly<{
  connect: (network: SocialNetwork) => void;
  reconnect: (account: SocialAccountFacts) => void;
  manage: (account: SocialAccountFacts) => void;
  openDeveloperPortal: (network: 'x' | 'linkedin') => void;
  copy: (text: string) => void;
  openActionSettings: () => void;
  openPosts: () => void;
}>;

export type SocialSettingsPageProps = Readonly<{
  accounts: readonly SocialAccountFacts[];
  /** Posts that need the person, from `countSocialNeedsYou`. */
  needsYou: number;
  /**
   * The stable callback URL the person pastes into their own developer app (BYO app, owner Q2), as the host's
   * Connected Accounts owner reports it. Absent, the step says the connect sheet shows it.
   */
  callbackUrls?: Readonly<Partial<Record<'x' | 'linkedin', string>>>;
  networkMark: (network: SocialNetwork) => ReactNode;
  intents: SocialSettingsIntents;
  /** Open with the guided setup for this network showing (deep links, a just-failed connect). */
  initialSetup?: GuidedNetwork;
}>;

const NETWORKS: readonly SocialNetwork[] = ['x', 'linkedin', 'bluesky'];

type GuidedNetwork = 'x' | 'linkedin' | 'bluesky';

function GuidedSetup(
  props: Readonly<{
    network: GuidedNetwork;
    callbackUrl: string | undefined;
    intents: SocialSettingsIntents;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { network, intents } = props;
  const name = networkName(network);
  const connect = (
    <Button
      title={t('plugins.social.settings.connect', 'Connect {network}', {
        network: name,
      })}
      variant="primary"
      size="small"
      onPress={() => intents.connect(network)}
      testID={`social.settings.setup.${network}.connect`}
    />
  );
  if (network === 'bluesky') {
    return (
      <SetupSteps
        testID="social.settings.setup.bluesky"
        steps={[
          {
            key: 'password',
            title: t(
              'plugins.social.settings.bluesky.password',
              'Create an app password',
            ),
            detail: t(
              'plugins.social.settings.bluesky.password.detail',
              'Bluesky uses an app password, not your account password. Create one in Bluesky under Settings → Privacy and security → App passwords.',
            ),
          },
          {
            key: 'connect',
            title: t(
              'plugins.social.settings.bluesky.connect',
              'Connect with your handle',
            ),
            detail: t(
              'plugins.social.settings.bluesky.connect.detail',
              'Happier asks for your handle, the app password and, only if you run your own PDS, its server. They stay in this Account\u2019s Connected Accounts; agents never see them.',
            ),
            action: connect,
          },
        ]}
      />
    );
  }
  const callbackUrl = props.callbackUrl;
  return (
    <SetupSteps
      testID={`social.settings.setup.${network}`}
      steps={[
        {
          key: 'app',
          title: t(
            'plugins.social.settings.byo.app',
            'Create an app in the {network} developer portal',
            { network: name },
          ),
          detail: t(
            'plugins.social.settings.byo.app.detail',
            'Any name works. Your posts then never depend on a shared app.',
          ),
          action: (
            <Button
              title={t('plugins.social.settings.byo.portal', 'Open portal')}
              variant="secondary"
              size="small"
              onPress={() => intents.openDeveloperPortal(network)}
              testID={`social.settings.setup.${network}.portal`}
            />
          ),
        },
        {
          key: 'callback',
          title: t(
            'plugins.social.settings.byo.callback',
            'Set its callback URL',
          ),
          detail:
            callbackUrl === undefined
              ? t(
                  'plugins.social.settings.byo.callback.later',
                  'Happier shows the callback URL to paste when you connect.',
                )
              : network === 'x'
                ? t(
                    'plugins.social.settings.byo.callback.x',
                    'In the app\u2019s User authentication settings, turn on OAuth 2.0, pick Web App and Read and write, then paste this:',
                  )
                : t(
                    'plugins.social.settings.byo.callback.linkedin',
                    'Request Share on LinkedIn and add this redirect URL under Auth. Reading comments requires separate LinkedIn approval:',
                  ),
          ...(callbackUrl === undefined
            ? {}
            : {
                body: (
                  <Row gap="small" align="center" style={{ flexBasis: '100%', minWidth: 0 }}>
                    {/* The URL gives way (one line, ellipsis) so Copy always stays in reach beside it. */}
                    <Stack grow style={{ minWidth: 0, flexBasis: 0 }}>
                      <Text
                        variant="code"
                        numberOfLines={1}
                        value={callbackUrl}
                        testID={`social.settings.setup.${network}.callbackUrl`}
                      />
                    </Stack>
                    <Button
                      title={t('plugins.social.settings.byo.copy', 'Copy')}
                      variant="secondary"
                      size="small"
                      onPress={() => intents.copy(callbackUrl)}
                      testID={`social.settings.setup.${network}.copy`}
                    />
                  </Row>
                ),
              }),
        },
        {
          key: 'keys',
          title: t('plugins.social.settings.byo.keys', 'Paste the app\u2019s keys'),
          detail: t(
            'plugins.social.settings.byo.keys.detail',
            'Happier asks for the client ID and secret, then opens {network} to sign in as the account you post from. Agents never see the keys.',
            { network: name },
          ),
          action: connect,
        },
      ]}
    />
  );
}

function accountSubtitle(
  t: SocialTranslate,
  account: SocialAccountFacts,
): string | undefined {
  if (account.reconnectRequired) {
    return t(
      'plugins.social.settings.account.reconnect',
      'Signed out. Posts to {network} wait until you reconnect.',
      { network: networkName(account.network) },
    );
  }
  return account.connectionNote;
}

/**
 * Settings → Social (Growth Pack lab R3 `social-settings`, `social-setup`): which accounts agents may post from, how
 * they ask first, and one way to the queue in Growth. The queue itself never lives here.
 */
export function SocialSettingsPage(
  props: SocialSettingsPageProps,
): ReactElement {
  const t = usePluginTranslation();
  const [setup, setSetup] = useState<GuidedNetwork | null>(
    props.initialSetup ?? null,
  );
  const { intents } = props;
  return (
    <Screen testID="social.settings">
      <PageHeader
        title={t('plugins.social.title', 'Social')}
        description={t(
          'plugins.social.settings.description',
          'Connected accounts and approval preferences for posting.',
        )}
      />
      <ItemGroup
        title={t('plugins.social.settings.accounts', 'Accounts')}
        description={
          props.accounts.length === 0
            ? t(
                'plugins.social.settings.accounts.none',
                'Connect X, LinkedIn or Bluesky to publish and schedule posts.',
              )
            : t(
                'plugins.social.settings.accounts.description',
                'Agents publish from the accounts you connect here.',
              )
        }
        {...(setup === null
          ? {
              action: (
                <Button
                  title={t('plugins.social.settings.addAccount', 'Add account')}
                  variant="plain"
                  size="small"
                  onPress={() => setSetup('x')}
                  testID="social.settings.addAccount"
                />
              ),
            }
          : {})}
        testID="social.settings.accounts"
      >
        {props.accounts.map((account) => (
          <Item
            key={account.id}
            icon={props.networkMark(account.network)}
            title={accountTitle(account)}
            {...(accountSubtitle(t, account) === undefined
              ? {}
              : { subtitle: accountSubtitle(t, account) })}
            subtitleNumberOfLines={2}
            accessory={
              account.reconnectRequired ? (
                <Button
                  title={t('plugins.social.settings.reconnect', 'Reconnect')}
                  variant="secondary"
                  size="small"
                  onPress={() => intents.reconnect(account)}
                  testID={`social.settings.account.${account.id}.reconnect`}
                />
              ) : (
                <Text
                  variant="meta"
                  tone="secondary"
                  value={t('plugins.social.settings.connected', 'Connected')}
                />
              )
            }
            accessoryOutsidePressable
            onPress={() => intents.manage(account)}
            testID={`social.settings.account.${account.id}`}
          />
        ))}
        {setup === null ? null : (
          <Item
            icon={props.networkMark(setup)}
            title={t('plugins.social.settings.connect', 'Connect {network}', {
              network: networkName(setup),
            })}
            accessory={
              <Select
                label={t('plugins.social.settings.network', 'Network')}
                presentation="segmented"
                compact
                value={setup}
                options={NETWORKS.map((network) => ({
                  value: network,
                  label: networkName(network),
                }))}
                onChange={(value) => {
                  if (
                    value === 'x' ||
                    value === 'linkedin' ||
                    value === 'bluesky'
                  )
                    setSetup(value);
                }}
              />
            }
            accessoryWraps
            expanded
            expandedContent={
              <>
                <GuidedSetup
                  network={setup}
                  intents={intents}
                  callbackUrl={
                    setup === 'bluesky'
                      ? undefined
                      : props.callbackUrls?.[setup]
                  }
                />
                <Button
                  title={t('plugins.social.settings.cancel', 'Cancel')}
                  variant="plain"
                  size="small"
                  onPress={() => setSetup(null)}
                  testID="social.settings.setup.cancel"
                />
              </>
            }
            testID="social.settings.setup"
          />
        )}
      </ItemGroup>
      <ItemGroup
        title={t('plugins.social.settings.approval', 'Approval')}
        testID="social.settings.approval"
      >
        <Item
          icon={<Icon name="shield" tone="secondary" />}
          title={t(
            'plugins.social.settings.approval.row',
            'Before an agent posts',
          )}
          subtitle={t(
            'plugins.social.settings.approval.row.detail',
            'Posting and replying ask for approval by default. Change how Actions ask in Action settings.',
          )}
          subtitleNumberOfLines={2}
          detail={t('plugins.social.settings.approval.open', 'Action settings')}
          showChevron
          onPress={intents.openActionSettings}
          testID="social.settings.approval.row"
        />
      </ItemGroup>
      <ItemGroup
        title={t('plugins.social.settings.posts', 'Posts')}
        testID="social.settings.posts"
      >
        <Item
          icon={<Icon name="chart" tone="secondary" />}
          title={t(
            'plugins.social.settings.posts.row',
            'Queue, published posts and replies',
          )}
          subtitle={t(
            'plugins.social.settings.posts.row.detail',
            'In Growth, beside your sites',
          )}
          {...(props.needsYou > 0
            ? {
                detail: t(
                  'plugins.social.settings.posts.needsYou',
                  '{count} need you',
                  { count: props.needsYou },
                ),
                detailTone: 'warning' as const,
              }
            : {})}
          showChevron
          onPress={intents.openPosts}
          testID="social.settings.posts.row"
        />
      </ItemGroup>
    </Screen>
  );
}
