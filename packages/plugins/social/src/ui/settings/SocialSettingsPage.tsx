import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import {
  Button,
  Icon,
  Item,
  ItemGroup,
  LoadingState,
  PageHeader,
  Row,
  ScrollArea,
  SetupSteps,
  Stack,
  Text,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { SOCIAL_PLUGIN_ID } from '../../actionIds.js';
import {
  projectSocialProviders,
  type SocialAccountFacts,
  type SocialNetwork,
  type SocialProviderFacts,
  type SocialProviderRow,
} from '../model.js';
import {
  accountTitle,
  formatLocalizedNumber,
  networkName,
  type SocialTranslate,
} from '../posts/postWords.js';

/**
 * Every verb on Settings → Social goes to its owner: connecting, reconnecting and managing an account open the host's
 * Connected Accounts flow for that service (the host asks for and keeps every key and password; this page never
 * holds one), approval lives in Action settings, and the queue lives in Growth.
 */
export type SocialSettingsIntents = Readonly<{
  /** Open the host's Connected Accounts flow for the provider's service (native or contributed). */
  connect: (service: SocialProviderFacts['service']) => void;
  reconnect: (account: SocialAccountFacts) => void;
  manage: (account: SocialAccountFacts) => void;
  /** Open the network's developer page from {@link SOCIAL_DEVELOPER_PORTALS}. */
  openDeveloperPortal: (network: SocialNetwork) => void;
  copy: (text: string) => void;
  openActionSettings: () => void;
  openPosts: () => void;
}>;

export type SocialSettingsPageProps = Readonly<{
  accounts: readonly SocialAccountFacts[];
  /** The `providers-list` catalog: every network Social can post to, native and contributed. */
  providers: readonly SocialProviderFacts[];
  /** Posts that need the person, from `countSocialNeedsYou`. */
  needsYou: number;
  /**
   * The stable callback URL the person pastes into their own developer app (BYO app, owner Q2), as the host's
   * Connected Accounts owner reports it. Absent, the step says the connect sheet shows it.
   */
  callbackUrls?: Readonly<Partial<Record<'x' | 'linkedin', string>>>;
  networkMark: (network: SocialNetwork, label?: string) => ReactNode;
  intents: SocialSettingsIntents;
  /** What the page could not read, drawn under its header. */
  notice?: ReactNode;
  accountsStatus?: 'pending' | 'fulfilled' | 'rejected';
  /** Open with the guided setup for this network showing (deep links, a just-failed connect). */
  initialSetup?: SocialNetwork;
}>;

/** Where each network's own developer app or key is made; a network without one is connected from the host's sheet alone. */
export const SOCIAL_DEVELOPER_PORTALS: Readonly<Partial<Record<SocialNetwork, string>>> = {
  x: 'https://console.x.com/',
  linkedin: 'https://www.linkedin.com/developers/apps',
  instagram: 'https://developers.facebook.com/apps/',
  'facebook-pages': 'https://developers.facebook.com/apps/',
  threads: 'https://developers.facebook.com/apps/',
  devto: 'https://dev.to/settings/extensions',
};

function contributedNetworkLabel(provider: SocialProviderFacts): string | undefined {
  return provider.service.pluginId === SOCIAL_PLUGIN_ID ? undefined : provider.displayName;
}

function providerName(provider: SocialProviderFacts): string {
  return networkName(provider.id, contributedNetworkLabel(provider));
}

/** What the network supports and where its posts are sent from, as one line of facts. */
function capabilityLine(t: SocialTranslate, provider: SocialProviderFacts, locale: string): string {
  return [
    provider.maxLength >= Number.MAX_SAFE_INTEGER
      ? t('plugins.social.settings.cap.unlimited', 'No length limit')
      : t('plugins.social.settings.cap.length', 'Up to {count} characters', {
          count: formatLocalizedNumber(provider.maxLength, locale),
        }),
    provider.supportsThreads ? t('plugins.social.settings.cap.threads', 'Multi-post threads') : null,
    provider.supportsVideo ? t('plugins.social.settings.cap.video', 'Video') : null,
    provider.requiresMedia ? t('plugins.social.settings.cap.media', 'Image or video required') : null,
    provider.requiresArticleTitle ? t('plugins.social.settings.cap.article', 'Articles with a title') : null,
    provider.supportsReplies ? t('plugins.social.settings.cap.replies', 'Replies') : null,
    provider.supportsMetrics ? t('plugins.social.settings.cap.metrics', 'Post numbers') : null,
    // Every network publishes through the connected Machine until a zero-Machine Social job producer exists;
    // `cloudEligible` only says the network's grant could be held for one.
    t('plugins.social.settings.cap.machine', 'Posts from your Machine'),
  ].filter((fact) => fact !== null).join(' \u00B7 ');
}

function connectionWords(t: SocialTranslate, row: SocialProviderRow): Readonly<{ text: string; tone?: 'warning' }> {
  if (row.reconnectRequired) return { text: t('plugins.social.settings.network.reconnect', 'Reconnect needed'), tone: 'warning' };
  if (row.accounts.length === 0) return { text: t('plugins.social.settings.network.none', 'Not connected') };
  if (row.accounts.length === 1) return { text: t('plugins.social.settings.connected', 'Connected') };
  return { text: t('plugins.social.settings.network.accounts', '{count} accounts', { count: row.accounts.length }) };
}

function GuidedSetup(
  props: Readonly<{
    provider: SocialProviderFacts;
    callbackUrl: string | undefined;
    intents: SocialSettingsIntents;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { provider, intents } = props;
  const network = provider.id;
  const name = providerName(provider);
  const connect = (
    <Button
      title={t('plugins.social.settings.connect', 'Connect {network}', {
        network: name,
      })}
      variant="primary"
      size="small"
      onPress={() => intents.connect(provider.service)}
      testID={`social.settings.setup.${network}.connect`}
    />
  );
  const portal = SOCIAL_DEVELOPER_PORTALS[network] === undefined ? undefined : (
    <Button
      title={t('plugins.social.settings.byo.portal', 'Open portal')}
      variant="secondary"
      size="small"
      onPress={() => intents.openDeveloperPortal(network)}
      testID={`social.settings.setup.${network}.portal`}
    />
  );
  if (network !== 'x' && network !== 'linkedin' && network !== 'bluesky') {
    return (
      <SetupSteps
        testID={`social.settings.setup.${network}`}
        steps={[
          {
            key: 'prepare',
            title: t('plugins.social.settings.guide.prepare', 'Before you connect'),
            detail: provider.connectGuide === undefined
              ? t(
                  'plugins.social.settings.guide.contributed',
                  'The plugin that adds {network} explains what it needs when you connect.',
                  { network: name },
                )
              : t(`plugins.social.settings.guide.${network}`, provider.connectGuide),
            ...(portal ? { action: portal } : {}),
          },
          {
            key: 'connect',
            title: t('plugins.social.settings.guide.connect', 'Connect {network}', { network: name }),
            detail: t(
              'plugins.social.settings.guide.connect.detail',
              'Happier keeps the sign-in or token in this Account\u2019s Connected Accounts; agents never see it.',
            ),
            action: connect,
          },
        ]}
      />
    );
  }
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
          ...(portal ? { action: portal } : {}),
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
      { network: networkName(account.network, account.networkLabel) },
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
  const { locale } = useSurfaceContext();
  const [setup, setSetup] = useState<SocialNetwork | null>(
    props.initialSetup ?? null,
  );
  const { intents, accountsStatus = 'fulfilled' } = props;
  const rows = useMemo(
    () => projectSocialProviders({ providers: props.providers, accounts: props.accounts }),
    [props.providers, props.accounts],
  );
  return (
    <ScrollArea testID="social.settings">
      <PageHeader
        title={t('plugins.social.title', 'Social')}
        description={t(
          'plugins.social.settings.description',
          'Connected accounts and approval preferences for posting.',
        )}
      />
      {props.notice}
      <ItemGroup
        title={t('plugins.social.settings.accounts', 'Accounts')}
        description={
          accountsStatus !== 'fulfilled' ? undefined : props.accounts.length === 0
            ? t(
                'plugins.social.settings.accounts.none',
                'Connect a network below to publish and schedule posts.',
              )
            : t(
                'plugins.social.settings.accounts.description',
                'Agents publish from the accounts you connect here.',
              )
        }
        // Nothing connected yet: the sentence stands alone instead of over an empty box.
        {...(props.accounts.length === 0 ? { surface: 'none' as const } : {})}
        testID="social.settings.accounts"
      >
        {accountsStatus === 'pending' ? <LoadingState layout="line" title={t('plugins.social.loadingAccounts', 'Reading connected accounts')} /> : null}
        {props.accounts.map((account) => (
          <Item
            key={`${account.service?.pluginId ?? ''}:${account.network}:${account.id}`}
            icon={props.networkMark(account.network, account.networkLabel)}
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
      </ItemGroup>
      <ItemGroup
        title={t('plugins.social.settings.networks', 'Networks')}
        description={t(
          'plugins.social.settings.networks.description',
          'What each network supports and where its posts are sent from. Open one to connect an account.',
        )}
        testID="social.settings.networks"
      >
        {rows.map((row) => {
          const { provider } = row;
          const open = setup === provider.id;
          const status = accountsStatus === 'fulfilled' ? connectionWords(t, row) : undefined;
          return (
            <Item
              key={`${provider.service.pluginId}:${provider.id}`}
              icon={props.networkMark(provider.id, contributedNetworkLabel(provider))}
              title={provider.displayName}
              subtitle={capabilityLine(t, provider, locale)}
              subtitleNumberOfLines={2}
              {...(status ? { detail: status.text, ...(status.tone ? { detailTone: status.tone } : {}) } : {})}
              onPress={() => setSetup(open ? null : provider.id)}
              expanded={open}
              {...(open
                ? {
                    expandedContent: (
                      <GuidedSetup
                        provider={provider}
                        intents={intents}
                        callbackUrl={
                          provider.id === 'x' || provider.id === 'linkedin'
                            ? props.callbackUrls?.[provider.id]
                            : undefined
                        }
                      />
                    ),
                  }
                : {})}
              testID={`social.settings.network.${provider.id}`}
            />
          );
        })}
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
            'Posting and replying ask for approval by default.',
          )}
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
                detail: props.needsYou === 1 ? t('plugins.social.settings.posts.needsYouOne', '1 needs you') : t(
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
    </ScrollArea>
  );
}
