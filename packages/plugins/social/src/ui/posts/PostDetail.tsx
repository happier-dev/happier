import type { ReactElement, ReactNode } from 'react';
import { measureApprovalPostLength } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import {
  Avatar,
  Button,
  DetailsPaneFooter,
  FactStrip,
  Heading,
  Item,
  ItemGroup,
  Row,
  Stack,
  usePluginTheme,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  HappierSocialThreadPreview,
  type HappierSocialPostPart,
} from '@happier-dev/plugin-ui/components';
import type {
  SocialAccountFacts,
  SocialNetwork,
  SocialPartFacts,
  SocialPublishedPost,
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
  openSettings: () => void;
}>;

export type SocialNetworkMark = (network: SocialNetwork) => ReactNode;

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
  const unconfirmed = post.attention?.kind === 'notConfirmed' ? post.attention : null;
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
          accessory={unconfirmed ? undefined : (
            <Button
              title={t('plugins.social.action.reschedule', 'Reschedule…')}
              variant="secondary"
              size="small"
              onPress={() => intents.reschedule(post)}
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
      {unconfirmed?.profileUrl ? (
        <DetailsPaneFooter testID="social.detail.footer">
          <Button
            title={t('plugins.social.action.verify', 'Verify on profile')}
            variant="secondary"
            onPress={() => intents.verifyOnProfile(post)}
          />
        </DetailsPaneFooter>
      ) : null}
      {!unconfirmed && <DetailsPaneFooter testID="social.detail.footer">
        <Row gap="small" align="center">
          <Button
            title={t('plugins.social.action.editWithAgent', 'Edit with agent')}
            variant="secondary"
            onPress={() => intents.editWithAgent(post)}
            testID="social.detail.edit"
          />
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
      <ItemGroup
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
                  '{count} you haven’t answered. An agent drafts in your voice; you approve before it posts.',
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
      </ItemGroup>
    </Stack>
  );
}
