import { useMemo, useState, type ReactElement } from 'react';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  Badge,
  Button,
  Heading,
  Item,
  ItemGroup,
  LocalDateTimeField,
  Row,
  Select,
  Stack,
  Text,
  TextField,
  Toggle,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  resolveHappierFutureLocalDateTime,
  toHappierLocalDateTimeDraft,
} from '@happier-dev/plugin-ui/components';
import {
  accountKey,
  socialDraftTargets,
  type SocialAccountFacts,
  type SocialCampaign,
  type SocialDraftTarget,
  type SocialOptionalPlugin,
} from '../model.js';
import { SOCIAL_PLUGIN_ID } from '../../actionIds.js';
import { ThreadPreview, type SocialNetworkMark } from './PostDetail.js';
import {
  accountTitle,
  networkName,
  type SocialClock,
  type SocialTranslate,
} from './postWords.js';

/** What the Composer hands its owner: one draft, the accounts it goes to, its campaign and when. */
export type SocialComposerDraft = Readonly<{
  text: string;
  accounts: readonly QualifiedConnectedAccountRef[];
  campaign?: string;
  keywordListIds?: readonly string[];
  /** `null`: post now. */
  scheduledAt: number | null;
}>;

type TargetSettlement = 'published' | 'approvalRequested' | 'unconfirmed';
export type SocialComposerSubmission = Readonly<{
  complete: boolean;
  settled: ReadonlyMap<string, TargetSettlement>;
  /** The draft went to an agent Session to finish (scheduling needs a project); nothing is queued yet. */
  handoff?: 'session';
}>;

export type SocialComposerIntents = Readonly<{
  /** Publish or schedule through the Social Actions, one per account, under the person's Approval settings. */
  submit: (draft: SocialComposerDraft) => Promise<SocialComposerSubmission>;
  /** Start a Session that renders a branded graphic or carousel through Happier Design for this draft. */
  designVisual: (draft: SocialComposerDraft) => void;
  close: () => void;
}>;

export type SocialComposerProps = Readonly<{
  accounts: readonly SocialAccountFacts[];
  /** Campaigns already tagged on posts, so a known tag brings its Keyword Lists with it. */
  campaigns: readonly SocialCampaign[];
  clock: SocialClock;
  networkMark: SocialNetworkMark;
  narrow: boolean;
  design: SocialOptionalPlugin;
  seo: SocialOptionalPlugin;
  intents: SocialComposerIntents;
}>;

function targetAccount(account: SocialAccountFacts): QualifiedConnectedAccountRef {
  return { accountId: account.id, service: account.service ?? { pluginId: SOCIAL_PLUGIN_ID, localId: account.network } };
}

function targetKey(account: SocialAccountFacts) {
  const { accountId, service } = targetAccount(account);
  return accountKey(accountId, service.localId, service.pluginId);
}

function targetLine(t: SocialTranslate, target: SocialDraftTarget, settlement?: TargetSettlement): string {
  if (settlement === 'published') return t('plugins.social.compose.published', 'Published');
  if (settlement === 'approvalRequested') return t('plugins.social.compose.approvalRequested', 'Awaiting approval');
  if (settlement === 'unconfirmed')
    return t('plugins.social.compose.unconfirmed', 'Publication unconfirmed. Check the profile before trying again.');
  if (target.account.reconnectRequired)
    return t(
      'plugins.social.compose.reconnect',
      'Reconnect it in Settings to post',
    );
  if (target.requirement === 'media_required')
    return t('plugins.social.compose.mediaRequired', 'Instagram requires an image or video.');
  if (target.requirement === 'article_title_required')
    return t('plugins.social.compose.articleTitleRequired', 'DEV requires an article title.');
  if (target.count === null || target.max === null)
    return networkName(target.account.network);
  const count = `${target.count.toLocaleString()}/${target.max.toLocaleString()}`;
  return target.state === 'over'
    ? t('plugins.social.compose.over', '{network} · {count}, over the limit', {
        network: networkName(target.account.network),
        count,
      })
    : `${networkName(target.account.network)} · ${count}`;
}

/**
 * Posts → New post: write it once, choose the accounts, and see each network's own version before it goes. The
 * counts are each network's unit from `account.info`; publishing and scheduling are the shipped Social Actions, so
 * the person's Approval settings decide what asks first.
 */
export function SocialComposer(props: SocialComposerProps): ReactElement {
  const t = usePluginTranslation();
  const { clock } = props;
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<readonly string[]>(() =>
    props.accounts
      .filter((account) => !account.reconnectRequired)
      .map(targetKey),
  );
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [campaign, setCampaign] = useState('');
  const [when, setWhen] = useState<'now' | 'schedule'>('now');
  const [at, setAt] = useState(() =>
    toHappierLocalDateTimeDraft(new Date(clock.now + 3_600_000)),
  );
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState<SocialComposerSubmission['settled']>(() => new Map());
  const [handedOff, setHandedOff] = useState(false);
  const all = useMemo(
    () =>
      socialDraftTargets({
        text,
        accounts: props.accounts,
        selected: props.accounts.map((account) => account.id),
      }),
    [props.accounts, text],
  );
  const chosen = all.filter(
    (target) =>
      selected.includes(targetKey(target.account)) && !settled.has(targetKey(target.account)) && !target.account.reconnectRequired,
  );
  const over = chosen.filter((target) => target.state === 'over');
  const missingRequirement = chosen.some((target) => target.requirement !== null);
  const preview =
    chosen.find((target) => targetKey(target.account) === previewId) ?? chosen[0];
  const tag = campaign.trim();
  const known = props.campaigns.find((entry) => entry.tag === tag);
  const scheduledAt =
    when === 'schedule'
      ? resolveHappierFutureLocalDateTime(at, Date.now())
      : null;
  const draft: SocialComposerDraft = {
    text: text.trim(),
    accounts: chosen.map((target) => targetAccount(target.account)),
    ...(tag === '' ? {} : { campaign: tag }),
    ...(known && known.keywordListIds.length > 0 && props.seo === 'available'
      ? { keywordListIds: known.keywordListIds }
      : {}),
    scheduledAt,
  };
  const ready =
    draft.text !== '' &&
    chosen.length > 0 &&
    over.length === 0 &&
    !missingRequirement &&
    (when === 'now' || scheduledAt !== null);
  const hint =
    chosen.length === 0
      ? (settled.size === 0 ? t('plugins.social.compose.hint.none', 'Choose at least one account') : null)
      : missingRequirement
        ? t('plugins.social.compose.hint.requirements', 'Deselect accounts whose requirements this draft does not meet.')
        : over.length > 0
          ? t(
              'plugins.social.compose.hint.over',
              '{ready} ready · {network} is over its limit',
              {
                ready: chosen.length - over.length,
                network: networkName(over[0]!.account.network),
              },
            )
          : t('plugins.social.compose.hint.ready', '{count} ready', { count: chosen.length });
  const primary =
    when === 'now'
      ? settled.size > 0
        ? t('plugins.social.compose.retry', 'Retry {count} accounts', { count: chosen.length })
        : t('plugins.social.compose.postNow', 'Post to {count} accounts', { count: chosen.length })
      : t('plugins.social.compose.schedule', 'Schedule {count} posts', {
          count: chosen.length,
        });

  const draftColumn = (
    <Stack gap="large" grow style={{ flexBasis: 0, minWidth: 0 }}>
      <TextField
        label={t('plugins.social.compose.text', 'Post text')}
        value={text}
        onChange={setText}
        multiline
        testID="social.compose.text"
      />
      {props.design === 'available' ? (
        <Row gap="small" align="center" testID="social.compose.design">
          <Button
            title={t('plugins.social.compose.designVisual', 'Design visual')}
            variant="secondary"
            size="small"
            disabled={draft.text === ''}
            onPress={() => props.intents.designVisual(draft)}
            testID="social.compose.designVisual"
          />
          <Stack grow>
            <Text
              variant="meta"
              tone="secondary"
              value={t(
                'plugins.social.compose.designVisual.description',
                'An agent renders a branded graphic or carousel from your project\u2019s DESIGN.md and attaches it here.',
              )}
            />
          </Stack>
        </Row>
      ) : (
        <Text
          variant="meta"
          tone="secondary"
          testID="social.compose.designMissing"
          value={t(
            'plugins.social.compose.designMissing',
            'Happier Design isn\u2019t installed, so Design visual isn\u2019t available. Attach an image or Happier Artifact instead.',
          )}
        />
      )}
      <Stack gap="small">
        <TextField
          label={t('plugins.social.compose.campaign', 'Campaign tag')}
          value={campaign}
          onChange={setCampaign}
          autoCapitalize="none"
          autoCorrect={false}
          testID="social.compose.campaign"
        />
        {tag === '' ? null : props.seo === 'unavailable' ? (
          <Text
            variant="meta"
            tone="secondary"
            testID="social.compose.keywordsMissing"
            value={t(
              'plugins.social.compose.keywords.missing',
              'Happier SEO isn\u2019t installed, so this draft uses no Keyword Lists.',
            )}
          />
        ) : known && known.keywordListIds.length > 0 ? (
          <Row gap="xsmall" align="center" testID="social.compose.keywords">
            <Badge>
              {t('plugins.social.compose.keywords', '{count} Keyword Lists', {
                count: known.keywordListIds.length,
              })}
            </Badge>
            <Text
              variant="meta"
              tone="secondary"
              value={t(
                'plugins.social.compose.keywords.description',
                'Agents drafting for {campaign} use these words.',
                { campaign: tag },
              )}
            />
          </Row>
        ) : null}
      </Stack>
      <ItemGroup
        title={t('plugins.social.compose.networks', 'Networks')}
        description={t(
          'plugins.social.compose.networks.description',
          'Each account gets this post in its network\u2019s own form. Press one to preview it.',
        )}
        testID="social.compose.networks"
      >
        {all.map((target) => {
          const key = targetKey(target.account);
          const settlement = settled.get(key);
          const on =
            selected.includes(key) && settlement === undefined &&
            !target.account.reconnectRequired;
          return (
            <Item
              key={key}
              icon={props.networkMark(target.account.network)}
              title={accountTitle(target.account)}
              subtitle={targetLine(t, target, settlement)}
              {...((target.state === 'over' || target.requirement !== null) && on
                ? { tone: 'danger' as const }
                : settlement === 'unconfirmed' || target.state === 'near' && on
                  ? { tone: 'warning' as const }
                  : {})}
              onPress={() => setPreviewId(key)}
              accessory={
                <Toggle
                  label={t(
                    'plugins.social.compose.include',
                    'Include {account}',
                    { account: accountTitle(target.account) },
                  )}
                  value={on}
                  disabled={busy || settlement !== undefined || target.account.reconnectRequired}
                  onChange={(value) =>
                    setSelected((current) =>
                      value
                        ? [...current, key]
                        : current.filter((id) => id !== key),
                    )
                  }
                  testID={`social.compose.include.${target.account.id}`}
                />
              }
              testID={`social.compose.target.${target.account.id}`}
            />
          );
        })}
      </ItemGroup>
      <Stack gap="small">
        <Select
          label={t('plugins.social.compose.when', 'When')}
          presentation="segmented"
          options={[
            {
              value: 'now',
              label: t('plugins.social.compose.when.now', 'Post now'),
            },
            {
              value: 'schedule',
              label: t('plugins.social.compose.when.schedule', 'Schedule'),
            },
          ]}
          value={when}
          onChange={(value) => {
            if (value === 'now' || value === 'schedule') setWhen(value);
          }}
          testID="social.compose.when"
        />
        {when === 'schedule' ? (
          <LocalDateTimeField
            value={at}
            onChange={setAt}
            nowMs={Date.now()}
            testIDPrefix="social.compose.scheduledAt"
            labels={{
              date: t('plugins.social.edit.date', 'Date'),
              time: t('plugins.social.edit.clockTime', 'Time'),
              pastInstant: t(
                'plugins.social.edit.future',
                'Choose a future time.',
              ),
            }}
          />
        ) : null}
      </Stack>
    </Stack>
  );

  const previewColumn = (
    <Stack
      gap="small"
      grow
      style={{ flexBasis: 0, minWidth: 0 }}
      testID="social.compose.preview"
    >
      <Heading level={3}>
        {t('plugins.social.compose.preview', 'Preview')}
      </Heading>
      {preview === undefined ? (
        <Text
          variant="meta"
          tone="secondary"
          value={t(
            'plugins.social.compose.preview.none',
            'Choose an account to see its version.',
          )}
        />
      ) : (
        <>
          {chosen.length > 1 ? (
            <Select
              label={t(
                'plugins.social.compose.preview.network',
                'Preview network',
              )}
              presentation="menu"
              options={chosen.map((target) => ({
                value: targetKey(target.account),
                label: `${networkName(target.account.network)} · ${accountTitle(target.account)}`,
              }))}
              value={targetKey(preview.account)}
              onChange={(value) => {
                if (typeof value === 'string') setPreviewId(value);
              }}
              testID="social.compose.previewNetwork"
            />
          ) : null}
          <ThreadPreview
            account={preview.account}
            parts={[
              {
                text:
                  text === ''
                    ? t(
                        'plugins.social.compose.preview.empty',
                        'Your post appears here as it will go out.',
                      )
                    : text,
              },
            ]}
            mark={props.networkMark}
            narrow={props.narrow}
          />
        </>
      )}
    </Stack>
  );

  return (
    <Stack gap="large" testID="social.compose">
      <Row gap="small" align="center">
        <Stack grow>
          <Heading level={2}>
            {t('plugins.social.compose.title', 'New post')}
          </Heading>
          <Text
            variant="meta"
            tone="secondary"
            value={t(
              'plugins.social.compose.description',
              'Write it once. Each network gets its own version, and you see each one before it goes.',
            )}
          />
        </Stack>
        <Button
          title={t('plugins.social.compose.close', 'Back to posts')}
          variant="plain"
          disabled={busy}
          onPress={props.intents.close}
          testID="social.compose.close"
        />
      </Row>
      {props.narrow ? (
        <>
          {draftColumn}
          {previewColumn}
        </>
      ) : (
        <Row gap="xlarge" align="flex-start">
          {draftColumn}
          {previewColumn}
        </Row>
      )}
      <Row gap="small" align="center" testID="social.compose.footer">
        <Stack grow gap="xsmall">
          {handedOff ? <Text
            variant="meta"
            tone="warning"
            value={t(
              'plugins.social.compose.handoff',
              'Opened a Session to finish scheduling. This post is not scheduled until that Session schedules it.',
            )}
            testID="social.compose.handoff"
          /> : null}
          {hint === null ? null : <Text
            variant="meta"
            tone={over.length > 0 || missingRequirement ? 'danger' : 'secondary'}
            value={hint}
            testID="social.compose.hint"
          />}
        </Stack>
        <Button
          title={primary}
          disabled={!ready || busy}
          onPress={async () => {
            setBusy(true);
            try {
              const submission = await props.intents.submit(draft);
              const next = new Map([...settled, ...submission.settled]);
              setSettled(next);
              setHandedOff(submission.handoff === 'session');
              if (submission.complete && ![...next.values()].includes('unconfirmed')) props.intents.close();
            } finally {
              setBusy(false);
            }
          }}
          testID="social.compose.submit"
        />
      </Row>
    </Stack>
  );
}
