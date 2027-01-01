import { useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { measureApprovalPostLength } from '@happier-dev/plugin-sdk/actions';
import {
  Avatar,
  Button,
  ContentInset,
  DetailsPaneFooter,
  FactStrip,
  HAPPIER_PAGE_METRICS,
  Heading,
  Icon,
  Item,
  ItemGroup,
  Row,
  ScrollArea,
  Select,
  Stack,
  Surface,
  Text,
  TextField,
  usePluginTheme,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  HappierPressable,
  happierFocusRingStyle,
  HappierSocialThreadPreview,
  toHappierLocalDateTimeDraft,
  type HappierSocialPostPart,
} from '@happier-dev/plugin-ui/components';
import { findUnboundMedia } from '../../postDraft.js';
import { SocialScheduleTime, useSocialScheduleTime, type ReadSocialSlot } from './SocialScheduleTime.js';
import { mediaFileName, mediaKind, PostImage, PostMediaStrip, usePostImages } from './postImages.js';
import { canRescheduleSocialPost, formatSocialDate, formatSocialDateTime } from '../model.js';
import type {
  SocialAccountFacts,
  SocialMediaFacts,
  SocialNetwork,
  SocialPartFacts,
  SocialPostMetrics,
  SocialPublishedPost,
  SocialPublishedPostRef,
  SocialQueuedPost,
  SocialReply,
  SocialSiteAttribution,
} from '../model.js';
import {
  accountTitle,
  attentionWords,
  compactNumber,
  networkName,
  previewNetwork,
  rejectedWords,
  timeWords,
  whenWords,
  type SocialClock,
  type SocialTranslate,
} from './postWords.js';

type ScheduledEdit = { expectedRevision?: number; parts?: readonly SocialPartFacts[]; scheduledAt?: number };
type ScheduledEditResult = boolean | 'approval_declined' | 'not_changed';

/** What the person can ask for from a post; the page's owner routes each through its Action or host intent. */
export type SocialPostIntents = Readonly<{
  draftWithAgent: () => void;
  editWithAgent: (post: SocialQueuedPost) => void;
  postNow: (post: SocialQueuedPost) => void;
  reschedule: (post: SocialQueuedPost) => void;
  cancel: (post: SocialQueuedPost) => void;
  relinkFile: (post: SocialQueuedPost) => void;
  verifyOnProfile: (post: SocialQueuedPost) => void;
  reconnect?: (post: SocialQueuedPost) => void;
  postTheRest: (post: SocialQueuedPost) => void;
  openLink: (url: string) => void;
  replyWithAgent: (reply: SocialReply, post: SocialPublishedPost) => void;
  renderPublishedReplies?: (post: SocialPublishedPost, postId: string) => ReactNode;
  rescheduleAccounts?: (post: SocialQueuedPost) => readonly string[];
  saveScheduled?: (post: SocialQueuedPost, patch: ScheduledEdit) => Promise<ScheduledEditResult>;
  nextSlot?: (post: SocialQueuedPost, ...slot: Parameters<ReadSocialSlot>) => Promise<number | null>;
  reconcile?: (post: SocialQueuedPost, resolution: { status: 'failed' } | { status: 'published'; posts: readonly SocialPublishedPostRef[] }) => Promise<boolean>;
  openSettings: () => void;
  /** The post's own performance read on open (`published-metrics`); absent, the page shows the facts it was given. */
  renderPublishedMetrics?: (post: SocialPublishedPost, narrow: boolean) => ReactNode;
  /** Ask an agent to add Happier Analytics to the site, so the post's visits can be counted. */
  addAnalytics?: () => void;
  /** One timed follow-up reply after the post went out (`social-auto-plug-schedule`). */
  scheduleAutoPlug?: (post: SocialPublishedPost, plug: Readonly<{ text: string; delayMinutes: number }>) => Promise<boolean>;
  /** Post it again through the evergreen Action, unchanged or reworded by an agent; either asks under Approval settings. */
  repostEvergreen?: (post: SocialPublishedPost) => void;
  rewordEvergreen?: (post: SocialPublishedPost) => void;
}>;

export type SocialNetworkMark = (network: SocialNetwork, label?: string) => ReactNode;

function OutcomeForm({ post, reconcile }: {
  post: SocialQueuedPost; reconcile: NonNullable<SocialPostIntents['reconcile']>;
}) {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const attention = post.attention;
  const known = attention?.kind === 'notConfirmed' ? attention.published ?? [] : [];
  const [posts, setPosts] = useState<readonly SocialPublishedPostRef[]>(
    () => post.parts.map((_, index) => known[index] ?? { id: '', url: '' }),
  );
  const [busy, setBusy] = useState(false);
  const settle = async (resolution: Parameters<typeof reconcile>[1]) => {
    setBusy(true);
    try { await reconcile(post, resolution); }
    finally { setBusy(false); }
  };
  return <ItemGroup title={t('plugins.social.recovery.title', 'Publication outcome')}
    description={t('plugins.social.recovery.description', 'Check the network and confirm the original send has stopped. Record the post links if it went out.')}>
    <ContentInset>
    <Stack gap="medium" style={{ paddingVertical: theme.spacing.medium }}>
    {posts.map((entry, index) => {
      if (known[index]) return <Text key={index} value={entry.url} />;
      const change = (field: 'id' | 'url', value: string) => setPosts(previous =>
        previous.map((entry, current) => current === index ? { ...entry, [field]: value } : entry));
      return <Stack key={index} gap="small">
        <TextField label={t('plugins.social.recovery.id', 'Network post ID for part {part}', { part: index + 1 })}
          value={entry.id} onChange={value => change('id', value)} autoCapitalize="none" autoCorrect={false} />
        <TextField label={t('plugins.social.recovery.url', 'Post URL for part {part}', { part: index + 1 })}
          value={entry.url} onChange={value => change('url', value)} keyboardType="url" />
      </Stack>;
    })}
    <Row gap="small">
      <Button title={t('plugins.social.recovery.published', 'Mark as published')}
        disabled={busy || posts.some(({ id, url }) => !id.trim() || !/^https:\/\//u.test(url))}
        onPress={() => settle({ status: 'published', posts })} />
      {attention?.kind === 'notConfirmed' && <Button
        title={t('plugins.social.recovery.failed', 'Mark as failed')} variant="secondary" disabled={busy}
        onPress={() => settle({ status: 'failed' })} />}
    </Row>
    </Stack>
    </ContentInset>
  </ItemGroup>;
}

/** A moved file keeps its approved digest, so the publisher still checks the bytes; its old Artifact copy no longer applies. */
function relinked(media: SocialMediaFacts, path: string): SocialMediaFacts {
  const { artifactId: _artifactId, artifactRevision: _artifactRevision, ...rest } = media;
  return { ...rest, path };
}

function ScheduledEditForm({ post, mode, rescheduleAccounts, onSave, nextSlot, proposedLocalDay }: {
  post: SocialQueuedPost; mode: 'parts' | 'time';
  rescheduleAccounts?: readonly string[];
  onSave: (patch: ScheduledEdit) => Promise<ScheduledEditResult>;
  nextSlot?: ReadSocialSlot;
  proposedLocalDay?: string;
}) {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const [parts, setParts] = useState(post.parts);
  const [expectedRevision] = useState(post.revision);
  const when = useSocialScheduleTime(post.scheduledAt, proposedLocalDay);
  const [settlement, setSettlement] = useState<'idle' | 'saving' | 'not_changed'>('idle');
  const saving = settlement === 'saving';
  const date = mode === 'time' ? when.instant : null;
  const needsMediaReview = mode === 'parts' && findUnboundMedia(parts) !== undefined;
  return <ItemGroup title={mode === 'time' ? t('plugins.social.edit.time', 'Schedule') : t('plugins.social.edit.parts', 'Edit post')}>
    <ContentInset>
    <Stack gap="medium" style={{ paddingVertical: theme.spacing.medium }}>
    {mode === 'time' && rescheduleAccounts && rescheduleAccounts.length > 1
      ? <Text tone="secondary" testID="social.edit.sharedSchedule" value={t('plugins.social.edit.sharedSchedule',
        'Changes the scheduled time for {accounts}.', { accounts: rescheduleAccounts.join(', ') })} /> : null}
    {mode === 'time' ? <SocialScheduleTime draft={when} testIDPrefix="social.edit.scheduledAt" disabled={saving}
      {...(nextSlot ? { nextSlot } : {})} /> :
      parts.map((part, index) => {
        const change = (next: SocialPartFacts) => setParts(parts => parts.map((part, at) => at === index ? next : part));
        return <Stack key={index} gap="small">
          <TextField label={t('plugins.social.edit.text', 'Text for part {part}', { part: index + 1 })} multiline
            value={part.text} onChange={text => change({ ...part, text })} />
          {part.media?.map((media, at) => <Row key={at} gap="small" align="flex-end">
            <Stack grow><TextField label={t('plugins.social.edit.path', 'Attachment {file} workspace path', { file: at + 1 })}
              value={media.path} autoCapitalize="none" autoCorrect={false}
              onChange={path => change({ ...part, media: part.media?.map((media, slot) =>
                slot === at ? relinked(media, path) : media) })} /></Stack>
            <Button title={t('plugins.social.edit.remove', 'Remove')} variant="plain"
              onPress={() => change({ ...part, media: part.media?.filter((_, slot) => slot !== at) })} />
          </Row>)}
          <Button title={t('plugins.social.edit.add', 'Add attachment')} variant="secondary"
            onPress={() => change({ ...part, media: [...(part.media ?? []), { path: '' }] })} />
        </Stack>;
      })}
    {needsMediaReview ? <Text tone="secondary" value={t('plugins.social.edit.mediaReview', 'An agent in this project can prepare the attachment for approval.')} /> : null}
    {settlement === 'not_changed'
      ? <Text tone="warning" value={t('plugins.social.edit.notChanged', 'Not changed')} /> : null}
    <Row gap="small" justify="flex-end"><Button title={needsMediaReview ? t('plugins.social.edit.reviewWithAgent', 'Review with agent') : t('plugins.social.edit.save', 'Save changes')}
      disabled={saving || (mode === 'time' ? when.finding || date === null : parts.some(part => part.media?.some(media => !media.path.trim())))}
      onPress={async () => {
        setSettlement('saving');
        let result: ScheduledEditResult | undefined;
        try {
          result = await onSave({
            ...(expectedRevision === undefined ? {} : { expectedRevision }),
            ...(date === null ? { parts } : { scheduledAt: date }),
          });
          if (result === 'approval_declined') {
            if (mode === 'time') when.edit(toHappierLocalDateTimeDraft(new Date(post.scheduledAt)));
            else setParts(post.parts);
          }
        } finally { setSettlement(result === 'approval_declined' || result === 'not_changed' ? 'not_changed' : 'idle'); }
      }} /></Row>
    </Stack>
    </ContentInset>
  </ItemGroup>;
}

/** The parts as the shared thread preview reads them: the preview, not this page, draws the thread. */
export function previewParts(
  parts: readonly SocialPartFacts[],
  renderMedia?: (media: SocialMediaFacts) => ReactNode,
): readonly HappierSocialPostPart[] {
  return parts.map((part) => ({
    text: part.text,
    ...(part.media?.length
      ? {
          media: part.media.map((media) => ({
            name: mediaFileName(media.path),
            kind: mediaKind(media),
            ...(media.altText === undefined ? {} : { altText: media.altText }),
            ...(renderMedia ? { preview: renderMedia(media) } : {}),
          })),
        }
      : {}),
  }));
}

const NO_MEDIA: readonly SocialMediaFacts[] = [];

/** A post exactly as its network shows it: the shared thread preview with the account's own limit and anatomy. */
export function ThreadPreview(
  props: Readonly<{
    account: SocialAccountFacts;
    parts: readonly SocialPartFacts[];
    mark: SocialNetworkMark;
    narrow: boolean;
    meta?: string;
    renderMedia?: (media: SocialMediaFacts) => ReactNode;
  }>,
): ReactElement {
  const theme = usePluginTheme();
  const { constraints } = props.account;
  const mark = props.mark(props.account.network, props.account.networkLabel);
  const network = previewNetwork(props.account.network);
  const imageOf = usePostImages(props.renderMedia ? NO_MEDIA : props.parts.flatMap((part) => part.media ?? []));
  const renderMedia = props.renderMedia ?? ((media: SocialMediaFacts) => {
    const uri = imageOf(media);
    return uri ? <PostImage media={media} uri={uri} fit="cover" /> : undefined;
  });
  return (
    <HappierSocialThreadPreview
      theme={theme}
      parts={previewParts(props.parts, renderMedia)}
      narrow={props.narrow}
      {...(network === undefined ? {} : { network })}
      testID="social.thread"
      author={{
        name: props.account.displayName,
        handle: props.account.handle,
        ...(mark ? { mark } : {}),
      }}
      {...(props.meta === undefined ? {} : { meta: props.meta })}
      {...(constraints === undefined
        ? {}
        : {
            length: {
              max: constraints.maxLength,
              measure: (text: string) => measureApprovalPostLength(text, constraints.lengthUnit),
            },
          })}
    />
  );
}

/**
 * A queued post: when and where it goes out, anything that needs the person, then the thread exactly as it will go
 * out (the same preview the Session approval card shows), and the post's verbs pinned at the bottom.
 */
export function QueuedPostDetail(
  props: Readonly<{
    post: SocialQueuedPost;
    published?: SocialPublishedPost;
    agentEdit?: ReactNode;
    clock: SocialClock;
    intents: SocialPostIntents;
    mark: SocialNetworkMark;
    narrow: boolean;
    proposedLocalDay?: string;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { post, published, clock, intents } = props;
  const { nextSlot } = intents;
  const [editor, setEditor] = useState<'parts' | 'time' | 'outcome' | null>(props.proposedLocalDay ? 'time' : null);
  const unconfirmed = post.attention?.kind === 'notConfirmed' ? post.attention : null;
  const reschedulable = canRescheduleSocialPost(post);
  const editable = reschedulable || post.attention?.kind === 'mediaMissing';
  const when = whenWords(t, post.scheduledAt, clock);
  const attention =
    post.attention === null
      ? null
      : attentionWords(
          t,
          post.attention,
          post.scheduledAt,
          clock,
          post.account,
          post.parts.length,
        );
  const attentionReason = post.attention?.kind === 'failed'
    ? [
        ...(post.attention.code === 'provider_rejected' ? [rejectedWords(t, post.account)] : []),
        reschedulable ? t(
          'plugins.social.detail.failed.accessReplaced',
          'The access approved for this post was replaced or removed, so nothing was sent. Choose Reschedule\u2026 to send it with the account\u2019s current access.',
        ) : t('plugins.social.detail.failed.reason', 'Choose Post now to try again, or cancel the post.'),
      ].join(' ')
    : attention?.reason;
  const preview = published ? (
    <PublishedPostDetail post={published} clock={clock} intents={intents} mark={props.mark} narrow={props.narrow} />
  ) : (
    <>
      <Surface tone="muted" padding="medium" testID="social.detail.when">
        <Row gap="medium" align="center">
          <Icon name="calendar" tone="secondary" />
          <Stack grow gap="xsmall" style={{ minWidth: 0, flexShrink: 1 }}>
            <Text variant="label" emphasis="semiBold" tone={attention === null ? 'neutral' : attention.tone}
              value={attention === null ? when : `${attention.word} \u00B7 ${when}`} />
            <Text variant="meta" tone="secondary" value={[
              t('plugins.social.detail.when', '{date}, {timeZone}.', {
                date: formatSocialDate(post.scheduledAt, clock.locale, clock.timeZone), timeZone: clock.timeZone }),
              attentionReason ?? (post.machineName === '' ? null : t(
                'plugins.social.detail.sender',
                '{machine} sends it; if it is off, the post waits for you.',
                { machine: post.machineName },
              )),
            ].filter(Boolean).join(' ')} />
          </Stack>
          {unconfirmed || (intents.saveScheduled && !reschedulable) ? null : (
            <Button
              title={t('plugins.social.action.reschedule', 'Reschedule…')}
              variant="secondary"
              size="small"
              onPress={() => intents.saveScheduled ? setEditor('time') : intents.reschedule(post)}
              testID="social.detail.reschedule"
            />
          )}
        </Row>
      </Surface>
      {post.attention?.kind === 'partial' ? (
        <ItemGroup
          title={t('plugins.social.detail.partial', 'Already out')}
          description={t(
            'plugins.social.detail.partial.description',
            'These went out. Post the rest when you are ready; nothing is sent twice.',
          )}
          action={
            <Button
              title={t('plugins.social.action.postRest', 'Post the rest')}
              variant="primary"
              size="small"
              onPress={() => intents.postTheRest(post)}
              testID="social.detail.postRest"
            />
          }
        >
          <ReceiptParts grouped urls={post.attention.published.map(({ url }) => url)} parts={post.parts} count={post.parts.length}
            network={t('plugins.social.published.viewOn', 'View on {network}', {
              network: networkName(post.account.network, post.account.networkLabel) })}
            openLink={intents.openLink} />
        </ItemGroup>
      ) : null}
      <Stack gap="small">
        <Row gap="small" align="baseline" justify="space-between">
          <Heading level={3}>
            {post.parts.length > 1 ? t('plugins.social.detail.thread', 'Thread') : t('plugins.social.column.post', 'Post')}
          </Heading>
          <Text variant="meta" tone="secondary" value={t('plugins.social.detail.previewOn', 'Preview on {network}', {
            network: networkName(post.account.network, post.account.networkLabel) })} />
        </Row>
        <ThreadPreview
          account={post.account}
          parts={post.parts}
          mark={props.mark}
          narrow={props.narrow}
        />
      </Stack>
    </>
  );
  const connectionExpired = unconfirmed?.code === 'reconnect_required'
    || (post.attention?.kind === 'failed' && post.attention.code === 'reconnect_required');
  const reconnect = connectionExpired ? intents.reconnect : undefined;
  const reconnectButton = reconnect ? <Button
    title={t('plugins.social.settings.reconnect', 'Reconnect')}
    onPress={() => reconnect(post)}
  /> : null;
  return (
    <Stack gap="large" testID={`social.post.detail.${post.id}`}>
      {preview}
      {editor === 'outcome' && !published && unconfirmed && intents.reconcile ? <OutcomeForm post={post}
        reconcile={async (post, resolution) => {
          const saved = await intents.reconcile!(post, resolution);
          if (saved) setEditor(null);
          return saved;
        }} /> : null}
      {(editor === 'parts' || editor === 'time') && intents.saveScheduled ? <ScheduledEditForm key={editor} post={post} mode={editor}
        proposedLocalDay={props.proposedLocalDay}
        {...(editor === 'time' && intents.rescheduleAccounts ? { rescheduleAccounts: intents.rescheduleAccounts(post) } : {})}
        {...(nextSlot ? { nextSlot: (...slot) => nextSlot(post, ...slot) } : {})}
        onSave={async patch => { const saved = await intents.saveScheduled!(post, patch); if (saved === true) setEditor(null); return saved; }} /> : null}
      {props.agentEdit}
      {!published && unconfirmed && (reconnect || unconfirmed.profileUrl || intents.reconcile) ? (
        <DetailsPaneFooter testID="social.detail.footer">
          <Row gap="small" align="center" wrap>
          {reconnectButton}
          {unconfirmed.profileUrl ? <Button
            title={t('plugins.social.action.verify', 'Verify on profile')}
            variant="secondary"
            onPress={() => intents.verifyOnProfile(post)}
          /> : null}
          {intents.reconcile ? <Button title={t('plugins.social.recovery.record', 'Record outcome')}
            onPress={() => setEditor(editor === 'outcome' ? null : 'outcome')} /> : null}
          </Row>
        </DetailsPaneFooter>
      ) : null}
      {!published && !unconfirmed && <DetailsPaneFooter testID="social.detail.footer">
        <Row gap="small" align="center" wrap>
          {reconnectButton}
          {intents.saveScheduled && editable ? <Button
            title={post.attention?.kind === 'mediaMissing' ? t('plugins.social.action.relink', 'Relink file…') : t('plugins.social.action.edit', 'Edit post…')}
            variant="secondary"
            onPress={() => setEditor('parts')}
            testID="social.detail.edit"
          /> : null}
          {editable ? <Button
            title={t('plugins.social.action.editWithAgent', 'Edit with an agent')}
            variant="secondary"
            onPress={() => intents.editWithAgent(post)}
            testID="social.detail.editWithAgent"
          /> : null}
          {post.attention?.kind !== 'partial' && (
            <Button
              title={t('plugins.social.action.postNow', 'Post now')}
              variant="plain"
              onPress={() => intents.postNow(post)}
              testID="social.detail.postNow"
            />
          )}
          <Stack grow />
          <Button
            title={t('plugins.social.action.cancelPost', 'Cancel post')}
            variant="plain"
            onPress={() => intents.cancel(post)}
            testID="social.detail.cancel"
          />
        </Row>
      </DetailsPaneFooter>}
    </Stack>
  );
}

/** One reply under a published post: who, what, and one press to answer it with an agent; answered replies step back. */
export function ReplyRow(
  props: Readonly<{
    reply: SocialReply;
    post: SocialPublishedPost;
    clock: SocialClock;
    intents: SocialPostIntents;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { reply } = props;
  return (
    <Item
      icon={<Avatar name={reply.author.name} />}
      title={reply.author.handle ? `${reply.author.name} ${reply.author.handle}` : reply.author.name}
      subtitle={reply.text}
      subtitleNumberOfLines={4}
      {...(reply.answered ? { tone: 'secondary' as const } : {})}
      detail={
        reply.answered
          ? t('plugins.social.reply.answered', 'You replied')
          : undefined
      }
      accessory={
        reply.answered ? undefined : (
          <Button
            title={t(
              'plugins.social.action.replyWithAgent',
              'Reply with agent',
            )}
            variant="secondary"
            size="small"
            onPress={() => props.intents.replyWithAgent(reply, props.post)}
            testID={`social.reply.${reply.id}.agent`}
          />
        )
      }
      accessoryWraps
      testID={`social.reply.${reply.id}`}
    />
  );
}

/** An opened detail scrolls on its own, and ends clear of its buttons: a thread is often longer than the page. */
export function SocialDetailScroll(props: Readonly<{ children: ReactNode }>): ReactElement {
  return <ScrollArea contentContainerStyle={{ paddingBottom: HAPPIER_PAGE_METRICS.groupSeparatorGapPx }}>{props.children}</ScrollArea>;
}

/** Growth Pack lab `.gp-receipt`. */
const RECEIPT = { radius: 12, inset: 12, groupInset: 16, headInset: 10, rowInset: 8, number: 28 } as const;

/** One line per post of a thread that went out: its place, its words, its picture and its own link. */
function ReceiptParts(props: Readonly<{
  urls: readonly string[];
  parts: readonly SocialPartFacts[];
  /** How many posts the thread has, also when only some of them are out. */
  count: number;
  /** What a press does, for assistive technology ("View on Mastodon"). */
  network: string;
  openLink: SocialPostIntents['openLink'];
  /** The lines stand in a titled group of their own: on its edge, with no divider above the first. */
  grouped?: boolean;
}>): ReactElement {
  const theme = usePluginTheme();
  const { parts, count } = props;
  return <>{props.urls.map((url, index) => {
    const media = parts[index]?.media?.slice(0, 1);
    return (
      <HappierPressable
        key={index}
        accessibilityRole="link"
        accessibilityLabel={`${index + 1}/${count} ${parts[index]?.text ?? ''}`}
        accessibilityHint={props.network}
        onPress={() => props.openLink(url)}
        testID={`social.published.open.${index + 1}`}
        style={(state) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36,
          paddingHorizontal: props.grouped ? RECEIPT.groupInset : RECEIPT.inset, paddingVertical: RECEIPT.rowInset,
          ...(index === 0 && props.grouped ? {} : { borderTopWidth: 1, borderTopColor: theme.colors.divider }),
          ...(state.hovered || state.pressed ? { backgroundColor: theme.colors.control } : {}),
          ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.focus, placement: 'inset' }) })}
      >
        <View style={{ width: RECEIPT.number }}>
          <Text variant="meta" tone="muted" value={`${index + 1}/${count}`} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text variant="body" numberOfLines={1} value={parts[index]?.text ?? ''} />
        </View>
        {media?.length ? <PostMediaStrip size="receipt" parts={[{ text: '', media }]} /> : null}
        <Icon name="external" size="small" tone="muted" />
      </HappierPressable>
    );
  })}</>;
}

/** What went out, from which account and when, and the way to it on its network; a thread names each post's own link. */
function PostedReceipt(
  props: Readonly<{ post: SocialPublishedPost; clock: SocialClock; mark: SocialNetworkMark; openLink: SocialPostIntents['openLink'] }>,
): ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const { post, clock } = props;
  const viewOn = t('plugins.social.published.viewOn', 'View on {network}', {
    network: networkName(post.account.network, post.account.networkLabel) });
  const count = post.postUrls.length;
  return (
    <View testID="social.published.receipt" style={{ borderRadius: RECEIPT.radius, borderWidth: 1, borderColor: theme.colors.divider, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: RECEIPT.inset, paddingVertical: RECEIPT.headInset }}>
        {props.mark(post.account.network, post.account.networkLabel)}
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 }}>
          <Text variant="body" emphasis="semiBold" value={count > 1
            ? t('plugins.social.published.thread', 'Posted a {count}-part thread', { count })
            : t('plugins.social.published.post', 'Posted')} />
          <Text variant="meta" tone="muted" value={`${accountTitle(post.account)} · ${whenWords(t, post.publishedAt, clock)}`} />
        </View>
        <HappierPressable
          accessibilityRole="link"
          accessibilityLabel={viewOn}
          onPress={() => props.openLink(post.url)}
          hitSlop={RECEIPT.headInset}
          testID="social.published.open"
          style={(state) => ({ flexDirection: 'row', alignItems: 'center', gap: 2, borderRadius: 4,
            opacity: state.pressed ? 0.7 : 1,
            ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.focus }) })}
        >
          <Text variant="meta" tone="secondary" value={viewOn} />
          <Icon name="external" size="small" tone="secondary" />
        </HappierPressable>
      </View>
      {count > 1 ? <ReceiptParts urls={post.postUrls} parts={post.parts} count={count} network={viewOn} openLink={props.openLink} /> : null}
    </View>
  );
}

/** A published post: four quiet numbers, the thread as it went out, and what came back. */
export function PublishedPostDetail(
  props: Readonly<{
    post: SocialPublishedPost;
    replyPostId?: string;
    clock: SocialClock;
    intents: SocialPostIntents;
    mark: SocialNetworkMark;
    narrow: boolean;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { post, clock } = props;
  const waiting = post.replies.filter((reply) => reply.answered === false).length;
  const allAnswered = post.replies.every((reply) => reply.answered === true);
  return (
    <Stack gap="large" testID={`social.published.detail.${post.id}`}>
      {props.intents.renderPublishedMetrics ? props.intents.renderPublishedMetrics(post, props.narrow) : (
        <PerformanceFacts
          metrics={post.metrics}
          site={post.site}
          clock={clock}
          narrow={props.narrow}
          {...(props.intents.addAnalytics ? { onAddAnalytics: props.intents.addAnalytics } : {})}
        />
      )}
      <Stack gap="small">
        <Heading level={3}>
          {post.parts.length > 1 ? t('plugins.social.detail.thread', 'Thread') : t('plugins.social.column.post', 'Post')}
        </Heading>
        <ThreadPreview
          account={post.account}
          parts={post.parts}
          mark={props.mark}
          narrow={props.narrow}
          meta={timeWords(post.publishedAt, clock)}
        />
      </Stack>
      <PostedReceipt post={post} clock={clock} mark={props.mark} openLink={props.intents.openLink} />
      {props.intents.renderPublishedReplies ? props.intents.renderPublishedReplies(post, props.replyPostId ?? post.id) : <ItemGroup
        surface="none"
        title={t('plugins.social.detail.replies', 'Replies')}
        description={
          post.replies.length === 0
            ? t('plugins.social.detail.replies.none', 'No replies yet.')
            : allAnswered
              ? t(
                  'plugins.social.detail.replies.allAnswered',
                  'You answered every reply.',
                )
              : waiting === 0
                ? undefined
                : t(
                  'plugins.social.detail.replies.waiting',
                  '{count} you haven\u2019t answered.',
                  { count: waiting },
                )
        }
      >
        {post.replies.map((reply) => (
          <ReplyRow
            key={JSON.stringify([reply.postId, reply.id])}
            reply={reply}
            post={post}
            clock={clock}
            intents={props.intents}
          />
        ))}
      </ItemGroup>}
      {props.intents.scheduleAutoPlug || props.intents.repostEvergreen ? (
        <AfterPosted post={post} clock={clock} intents={props.intents} />
      ) : null}
    </Stack>
  );
}

/** The network's own counts in a fixed order, then any other count it reports, each under its own name. */
const COUNT_ORDER = ['views', 'impressions', 'likes', 'reposts', 'replies', 'bookmarks'] as const;

function countLabel(t: SocialTranslate, name: string): string {
  switch (name) {
    case 'views': return t('plugins.social.metric.views', 'Views');
    case 'impressions': return t('plugins.social.metric.impressions', 'Impressions');
    case 'likes': return t('plugins.social.metric.likes', 'Likes');
    case 'reposts': return t('plugins.social.metric.reposts', 'Reposts');
    case 'replies': return t('plugins.social.metric.replies', 'Replies');
    case 'bookmarks': return t('plugins.social.metric.bookmarks', 'Bookmarks');
    default: return name.slice(0, 1).toUpperCase() + name.slice(1);
  }
}

/**
 * A post's performance: what the network reports beside what Happier Analytics measured on the site, never blended.
 * A count nobody measured reads "Not measured", never 0; a network that reports nothing says so in one line.
 */
export function PerformanceFacts(
  props: Readonly<{
    /** `unsupported`: this network shares no per-post numbers; `null`: none were read. */
    metrics: SocialPostMetrics | 'unsupported' | null;
    site: SocialSiteAttribution;
    clock: SocialClock;
    narrow: boolean;
    onAddAnalytics?: () => void;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { metrics, site, clock } = props;
  const notMeasured = t('plugins.social.metric.notMeasured', 'Not measured');
  const counts = metrics !== null && metrics !== 'unsupported' ? metrics.counts : {};
  const names = [
    ...COUNT_ORDER.filter((name) => counts[name] !== undefined),
    ...Object.keys(counts).filter((name) => !(COUNT_ORDER as readonly string[]).includes(name)),
  ];
  const siteDetail = site.status === 'measured'
    ? t('plugins.social.metric.site.source', 'Happier Analytics')
    : site.reason === 'analyticsMissing'
      ? t('plugins.social.metric.site.missing', 'Analytics not connected')
      : site.reason === 'noAttribution' ? t('plugins.social.metric.site.none', 'No tagged visits yet') : undefined;
  const goal = site.status === 'measured' ? site.goal : undefined;
  const goalCount = site.status === 'measured' ? goal?.count ?? site.signUps : undefined;
  const goalRequired = site.status === 'measured' ? goalCount === undefined : site.reason === 'goalRequired';
  const facts = [
    ...names.map((name) => ({
      key: name,
      label: countLabel(t, name),
      value: compactNumber(counts[name]!, clock.locale),
    })),
    {
      key: 'siteClicks',
      label: t('plugins.social.metric.siteClicks', 'Site clicks'),
      value: site.status === 'measured' ? compactNumber(site.siteClicks, clock.locale) : notMeasured,
      detail: siteDetail,
      testID: 'social.metric.siteClicks',
    },
    {
      key: 'signUps',
      label: goal ? t('plugins.social.metric.conversions', 'Conversions') : t('plugins.social.metric.signUps', 'Sign-ups'),
      value: goalCount === undefined ? notMeasured : compactNumber(goalCount, clock.locale),
      detail: goalRequired ? t('plugins.social.metric.site.chooseGoal', 'Choose a goal') : goal?.event ?? siteDetail,
      testID: 'social.metric.signUps',
    },
  ];
  return (
    <Stack gap="small" testID="social.performance">
      <FactStrip layout="columns" narrow={props.narrow} facts={facts} />
      {site.status === 'measured' && site.observedEntries !== undefined ? (
        <Text variant="meta" tone="secondary" value={t(site.observedEntries === 1 ? 'plugins.social.metric.site.coverageOne' : 'plugins.social.metric.site.coverage',
          site.observedEntries === 1 ? '1 site entry observed · {date}' : '{count} site entries observed · {date}', {
            count: compactNumber(site.observedEntries, clock.locale),
            date: formatSocialDateTime(clock.locale, clock.timeZone, 'siteVisits', { dateStyle: 'medium' }, site.asOf),
          })} />
      ) : null}
      {metrics === 'unsupported' ? (
        <Text variant="meta" tone="secondary"
          value={t('plugins.social.metric.unsupported', 'This network shares no numbers per post.')} />
      ) : null}
      {site.status === 'notMeasured' && site.reason === 'analyticsMissing' ? (
        <Row gap="small" align="center" testID="social.performance.analyticsMissing">
          <Stack grow>
            <Text variant="meta" tone="secondary" value={t('plugins.social.metric.site.missing.reason',
              'Happier Analytics isn\u2019t on your site, so visits from this post can\u2019t be counted.')} />
          </Stack>
          {props.onAddAnalytics ? (
            <Button title={t('plugins.social.action.addAnalytics', 'Add Analytics with agent')} variant="plain" size="small"
              onPress={props.onAddAnalytics} testID="social.performance.addAnalytics" />
          ) : null}
        </Row>
      ) : null}
    </Stack>
  );
}

const PLUG_DELAYS = [30, 60, 180] as const;

/**
 * Rules for this post only, after it went out: one timed follow-up reply, and an evergreen repost. Each runs as an
 * Automation under the person's Approval settings; nothing here waits on likes or reads the network's insights.
 */
function AfterPosted(
  props: Readonly<{ post: SocialPublishedPost; clock: SocialClock; intents: SocialPostIntents }>,
): ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const { post, clock, intents } = props;
  const [text, setText] = useState('');
  const [delay, setDelay] = useState<number>(PLUG_DELAYS[0]);
  const [busy, setBusy] = useState(false);
  const [scheduledDelay, setScheduledDelay] = useState<number>();
  const available: readonly number[] = PLUG_DELAYS.filter(minutes => post.publishedAt + minutes * 60_000 > clock.now);
  const selectedDelay = available.includes(delay) ? delay : available[0];
  const delayLabel = (minutes: number) => minutes < 60
    ? t('plugins.social.plug.minutes', '{count} min', { count: minutes })
    : t('plugins.social.plug.hours', '{count} h', { count: minutes / 60 });
  return (
    <ItemGroup
      title={t('plugins.social.after.title', 'After it\u2019s posted')}
      description={t('plugins.social.after.description',
        'Rules for this post only. Each runs as an Automation and follows your Approval settings.')}
      testID="social.after"
    >
      {intents.scheduleAutoPlug ? (
        <Stack gap="small" testID="social.autoPlug">
          <Item
            title={t('plugins.social.plug.title', 'Auto-plug')}
            subtitle={scheduledDelay !== undefined
              ? t('plugins.social.plug.scheduled', 'Follow-up scheduled {delay} after it\u2019s posted.', { delay: delayLabel(scheduledDelay) })
              : selectedDelay !== undefined
                ? t('plugins.social.plug.description',
                  'Reply once, {delay} after it\u2019s posted. You approve the reply like the post; likes never trigger it.',
                  { delay: delayLabel(selectedDelay) })
                : t('plugins.social.plug.elapsed', 'The follow-up time for this post has passed.')}
            subtitleNumberOfLines={3}
          />
          {selectedDelay !== undefined && scheduledDelay === undefined ? (
            <ContentInset>
              <Stack gap="small" style={{ paddingBottom: theme.spacing.medium }}>
                <Select
                  label={t('plugins.social.plug.delay', 'When')}
                  presentation="segmented"
                  options={available.map((minutes) => ({ value: minutes, label: delayLabel(minutes) }))}
                  value={selectedDelay}
                  onChange={(value) => { if (typeof value === 'number') setDelay(value); }}
                  testID="social.autoPlug.delay"
                />
                <TextField label={t('plugins.social.plug.text', 'Follow-up reply')} value={text} onChange={setText} multiline
                  testID="social.autoPlug.text" />
                <Row gap="small">
                  <Button
                    title={t('plugins.social.plug.schedule', 'Schedule follow-up')}
                    variant="secondary"
                    size="small"
                    disabled={busy || !text.trim()}
                    onPress={async () => {
                      setBusy(true);
                      try {
                        if (await intents.scheduleAutoPlug!(post, { text: text.trim(), delayMinutes: selectedDelay })) {
                          setScheduledDelay(selectedDelay);
                        }
                      }
                      finally { setBusy(false); }
                    }}
                    testID="social.autoPlug.schedule"
                  />
                </Row>
              </Stack>
            </ContentInset>
          ) : null}
        </Stack>
      ) : null}
      {intents.repostEvergreen ? (
        <Item
          title={t('plugins.social.evergreen.title', 'Evergreen')}
          subtitle={t('plugins.social.evergreen.description',
            'Post it again later. A reworded repost asks for your approval like any new post; unchanged copy uses the approval it already has.')}
          subtitleNumberOfLines={4}
          accessory={(
            <Row gap="small">
              {intents.rewordEvergreen ? (
                <Button title={t('plugins.social.evergreen.reword', 'Reword with agent')} variant="plain" size="small"
                  onPress={() => intents.rewordEvergreen!(post)} testID="social.evergreen.reword" />
              ) : null}
              <Button title={t('plugins.social.evergreen.repost', 'Repost')} variant="secondary" size="small"
                onPress={() => intents.repostEvergreen!(post)} testID="social.evergreen.repost" />
            </Row>
          )}
          accessoryWraps
          testID="social.evergreen"
        />
      ) : null}
    </ItemGroup>
  );
}
