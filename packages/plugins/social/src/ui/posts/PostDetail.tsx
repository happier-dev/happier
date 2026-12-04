import { useState, type ReactElement, type ReactNode } from 'react';
import { measureApprovalPostLength } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import {
  Avatar,
  Button,
  DetailsPaneFooter,
  FactStrip,
  Heading,
  Item,
  ItemGroup,
  LocalDateTimeField,
  Row,
  Stack,
  Text,
  TextField,
  usePluginTheme,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  HappierSocialThreadPreview,
  resolveHappierFutureLocalDateTime,
  toHappierLocalDateTimeDraft,
  type HappierSocialPostPart,
} from '@happier-dev/plugin-ui/components';
import type {
  SocialAccountFacts,
  SocialNetwork,
  SocialPartFacts,
  SocialPublishedPost,
  SocialPublishedPostRef,
  SocialQueuedPost,
  SocialReply,
} from '../model.js';
import {
  attentionWords,
  compactNumber,
  timeWords,
  whenWords,
  type SocialClock,
} from './postWords.js';

/** What the person can ask for from a post; the page's owner routes each through its Action or host intent. */
export type SocialPostIntents = Readonly<{
  draftWithAgent: () => void;
  editWithAgent: (post: SocialQueuedPost) => void;
  postNow: (post: SocialQueuedPost) => void;
  reschedule: (post: SocialQueuedPost) => void;
  cancel: (post: SocialQueuedPost) => void;
  relinkFile: (post: SocialQueuedPost) => void;
  verifyOnProfile: (post: SocialQueuedPost) => void;
  postTheRest: (post: SocialQueuedPost) => void;
  openLink: (url: string) => void;
  replyWithAgent: (reply: SocialReply, post: SocialPublishedPost) => void;
  renderPublishedReplies?: (post: SocialPublishedPost) => ReactNode;
  saveScheduled?: (post: SocialQueuedPost, patch: { parts?: readonly SocialPartFacts[]; scheduledAt?: number }) => Promise<boolean>;
  reconcile?: (post: SocialQueuedPost, resolution: { status: 'failed' } | { status: 'published'; posts: readonly SocialPublishedPostRef[] }) => Promise<boolean>;
  openSettings: () => void;
}>;

export type SocialNetworkMark = (network: SocialNetwork) => ReactNode;

function OutcomeForm({ post, reconcile }: {
  post: SocialQueuedPost; reconcile: NonNullable<SocialPostIntents['reconcile']>;
}) {
  const t = usePluginTranslation();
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
      {attention?.kind === 'notConfirmed' && !attention.reconciledFailure && <Button
        title={t('plugins.social.recovery.failed', 'Mark as failed')} variant="secondary" disabled={busy}
        onPress={() => settle({ status: 'failed' })} />}
    </Row>
  </ItemGroup>;
}

function ScheduledEditForm({ post, mode, onSave }: {
  post: SocialQueuedPost; mode: 'parts' | 'time';
  onSave: (patch: { parts?: readonly SocialPartFacts[]; scheduledAt?: number }) => Promise<boolean>;
}) {
  const t = usePluginTranslation();
  const [parts, setParts] = useState(post.parts);
  const [when, setWhen] = useState(() => toHappierLocalDateTimeDraft(new Date(post.scheduledAt)));
  const [saving, setSaving] = useState(false);
  const date = mode === 'time' ? resolveHappierFutureLocalDateTime(when, Date.now()) : null;
  return <ItemGroup title={mode === 'time' ? t('plugins.social.edit.time', 'Schedule') : t('plugins.social.edit.parts', 'Edit post')}>
    {mode === 'time' ? <LocalDateTimeField value={when} onChange={setWhen} nowMs={Date.now()} testIDPrefix="social.edit.scheduledAt"
      labels={{ date: t('plugins.social.edit.date', 'Date'), time: t('plugins.social.edit.clockTime', 'Time'),
        pastInstant: t('plugins.social.edit.future', 'Choose a future time.') }} /> :
      parts.map((part, index) => {
        const change = (next: SocialPartFacts) => setParts(parts => parts.map((part, at) => at === index ? next : part));
        return <Stack key={index} gap="small">
          <TextField label={t('plugins.social.edit.text', 'Text for part {part}', { part: index + 1 })} multiline
            value={part.text} onChange={text => change({ ...part, text })} />
          {part.media?.map((media, at) => <Row key={at} gap="small" align="center">
            <Stack grow><TextField label={t('plugins.social.edit.path', 'Attachment {file} workspace path', { file: at + 1 })}
              value={media.path} autoCapitalize="none" autoCorrect={false}
              onChange={path => change({ ...part, media: part.media?.map((media, slot) => slot === at ? { ...media, path } : media) })} /></Stack>
            <Button title={t('plugins.social.edit.remove', 'Remove')} variant="plain"
              onPress={() => change({ ...part, media: part.media?.filter((_, slot) => slot !== at) })} />
          </Row>)}
          <Button title={t('plugins.social.edit.add', 'Add attachment')} variant="secondary"
            onPress={() => change({ ...part, media: [...(part.media ?? []), { path: '' }] })} />
        </Stack>;
      })}
    <Button title={t('plugins.social.edit.save', 'Save changes')}
      disabled={saving || (mode === 'time' ? date === null : parts.some(part => part.media?.some(media => !media.path.trim())))}
      onPress={async () => {
        setSaving(true);
        try { await onSave(date === null ? { parts } : { scheduledAt: date }); }
        finally { setSaving(false); }
      }} />
  </ItemGroup>;
}

function fileName(path: string): string {
  return path.slice(
    Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1,
  );
}

/** The parts as the shared thread preview reads them: the preview, not this page, draws the thread. */
export function previewParts(
  parts: readonly SocialPartFacts[],
): readonly HappierSocialPostPart[] {
  return parts.map((part) => ({
    text: part.text,
    ...(part.media?.length
      ? {
          media: part.media.map((media) => ({
            name: fileName(media.path),
            kind:
              media.kind ??
              (/\.(mp4|mov|webm)$/iu.test(media.path)
                ? ('video' as const)
                : ('image' as const)),
            ...(media.altText === undefined ? {} : { altText: media.altText }),
          })),
        }
      : {}),
  }));
}

function ThreadPreview(
  props: Readonly<{
    account: SocialAccountFacts;
    parts: readonly SocialPartFacts[];
    mark: SocialNetworkMark;
    narrow: boolean;
    meta?: string;
  }>,
): ReactElement {
  const theme = usePluginTheme();
  const { constraints } = props.account;
  const mark = props.mark(props.account.network);
  return (
    <HappierSocialThreadPreview
      theme={theme}
      parts={previewParts(props.parts)}
      narrow={props.narrow}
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
    clock: SocialClock;
    intents: SocialPostIntents;
    mark: SocialNetworkMark;
    narrow: boolean;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { post, clock, intents } = props;
  const [editor, setEditor] = useState<'parts' | 'time' | 'outcome' | null>(null);
  const unconfirmed = post.attention?.kind === 'notConfirmed' ? post.attention : null;
  const editable = post.attention === null || post.attention.kind === 'missed' || post.attention.kind === 'mediaMissing';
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
  return (
    <Stack gap="large" testID={`social.post.detail.${post.id}`}>
      <ItemGroup>
        <Item
          title={attention === null ? when : `${attention.word} · ${when}`}
          titleNumberOfLines={2}
          subtitle={
            attention?.reason ??
            t(
              'plugins.social.detail.sender',
              '{machine} sends it; if it is off, the post waits for you.',
              { machine: post.machineName },
            )
          }
          subtitleNumberOfLines={3}
          {...(attention === null ? {} : { tone: attention.tone })}
          accessory={unconfirmed || (intents.saveScheduled && (!editable || post.attention?.kind === 'mediaMissing')) ? undefined : (
            <Button
              title={t('plugins.social.action.reschedule', 'Reschedule…')}
              variant="secondary"
              size="small"
              onPress={() => intents.saveScheduled ? setEditor('time') : intents.reschedule(post)}
              testID="social.detail.reschedule"
            />
          )}
        />
      </ItemGroup>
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
          {post.attention.published.map((published, index) => (
            <Item
              key={published.id}
              identifier
              title={published.url}
              subtitle={t(
                'plugins.social.detail.partial.part',
                'Post {index}',
                { index: index + 1 },
              )}
              showChevron
              onPress={() => intents.openLink(published.url)}
              testID={`social.detail.published.${published.id}`}
            />
          ))}
        </ItemGroup>
      ) : null}
      <Stack gap="small">
        <Heading level={3}>
          {t('plugins.social.detail.thread', 'Thread')}
        </Heading>
        <ThreadPreview
          account={post.account}
          parts={post.parts}
          mark={props.mark}
          narrow={props.narrow}
        />
      </Stack>
      {editor === 'outcome' && unconfirmed && intents.reconcile ? <OutcomeForm post={post}
        reconcile={async (post, resolution) => {
          const saved = await intents.reconcile!(post, resolution);
          if (saved) setEditor(null);
          return saved;
        }} /> : null}
      {(editor === 'parts' || editor === 'time') && editable && intents.saveScheduled ? <ScheduledEditForm key={editor} post={post} mode={editor}
        onSave={async patch => { const saved = await intents.saveScheduled!(post, patch); if (saved) setEditor(null); return saved; }} /> : null}
      {unconfirmed && (unconfirmed.profileUrl || intents.reconcile) ? (
        <DetailsPaneFooter testID="social.detail.footer">
          {unconfirmed.profileUrl ? <Button
            title={t('plugins.social.action.verify', 'Verify on profile')}
            variant="secondary"
            onPress={() => intents.verifyOnProfile(post)}
          /> : null}
          {intents.reconcile ? <Button title={t('plugins.social.recovery.record', 'Record outcome')}
            onPress={() => setEditor(editor === 'outcome' ? null : 'outcome')} /> : null}
        </DetailsPaneFooter>
      ) : null}
      {!unconfirmed && <DetailsPaneFooter testID="social.detail.footer">
        <Row gap="small" align="center">
          {!intents.saveScheduled || editable ? <Button
            title={intents.saveScheduled
              ? post.attention?.kind === 'mediaMissing' ? t('plugins.social.action.relink', 'Relink file…') : t('plugins.social.action.edit', 'Edit post…')
              : t('plugins.social.action.editWithAgent', 'Edit with agent')}
            variant="secondary"
            onPress={() => intents.saveScheduled ? setEditor('parts') : intents.editWithAgent(post)}
            testID="social.detail.edit"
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
      title={`${reply.author.name} ${reply.author.handle}`}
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

/** A published post: four quiet numbers, the thread as it went out, and what came back. */
export function PublishedPostDetail(
  props: Readonly<{
    post: SocialPublishedPost;
    clock: SocialClock;
    intents: SocialPostIntents;
    mark: SocialNetworkMark;
    narrow: boolean;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { post, clock } = props;
  const waiting = post.replies.filter((reply) => !reply.answered).length;
  return (
    <Stack gap="large" testID={`social.published.detail.${post.id}`}>
      {post.metrics === null ? null : (
        <FactStrip
          layout="columns"
          narrow={props.narrow}
          facts={[
            {
              key: 'views',
              label: t('plugins.social.metric.views', 'Views'),
              value: compactNumber(post.metrics.views, clock.locale),
            },
            {
              key: 'likes',
              label: t('plugins.social.metric.likes', 'Likes'),
              value: compactNumber(post.metrics.likes, clock.locale),
            },
            {
              key: 'reposts',
              label: t('plugins.social.metric.reposts', 'Reposts'),
              value: compactNumber(post.metrics.reposts, clock.locale),
            },
            {
              key: 'clicks',
              label: t('plugins.social.metric.siteClicks', 'Site clicks'),
              value: compactNumber(post.metrics.siteClicks, clock.locale),
            },
          ]}
        />
      )}
      <Stack gap="small">
        <Heading level={3}>
          {t('plugins.social.detail.thread', 'Thread')}
        </Heading>
        <ThreadPreview
          account={post.account}
          parts={post.parts}
          mark={props.mark}
          narrow={props.narrow}
          meta={timeWords(post.publishedAt, clock)}
        />
      </Stack>
      {props.intents.renderPublishedReplies ? props.intents.renderPublishedReplies(post) : <ItemGroup
        surface="none"
        title={t('plugins.social.detail.replies', 'Replies')}
        description={
          post.replies.length === 0
            ? t('plugins.social.detail.replies.none', 'No replies yet.')
            : waiting === 0
              ? t(
                  'plugins.social.detail.replies.allAnswered',
                  'You answered every reply.',
                )
              : t(
                  'plugins.social.detail.replies.waiting',
                  '{count} you haven’t answered.',
                  { count: waiting },
                )
        }
      >
        {post.replies.map((reply) => (
          <ReplyRow
            key={reply.id}
            reply={reply}
            post={post}
            clock={clock}
            intents={props.intents}
          />
        ))}
      </ItemGroup>}
    </Stack>
  );
}
