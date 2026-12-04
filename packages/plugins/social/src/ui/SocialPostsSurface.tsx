import { useMemo } from 'react';
import {
  defineUiSurface, ErrorState, LoadingState, Text,
  useExecutePluginAction, usePluginTranslation, useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS, SOCIAL_SETTINGS_PAGE } from '../actionIds.js';
import { draftInput } from '../postDraft.js';
import { projectSocialPublished, type SocialQueuedPost } from './model.js';
import { renderNetworkMark } from './posts/postWords.js';
import { PublishedReplies } from './posts/PublishedReplies.js';
import { SocialPostsPage } from './posts/SocialPostsPage.js';
import { socialRef, useSocialData } from './surfaceData.js';

export const renderSurface = defineUiSurface(function SocialPostsSurface({ hostApi }) {
  const t = usePluginTranslation();
  const { locale, accountScope } = useSurfaceContext();
  const { accounts, rows, queue, now, timeZone, accountsRead, historyRead, retryFailedReads, reloadAccounts, reloadHistory } = useSocialData(hostApi, true);
  const published = useMemo(() => projectSocialPublished({ posts: rows, accounts }), [rows, accounts]);
  const publish = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.publish));
  const cancel = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.scheduledCancel));
  const reconcile = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.scheduledReconcile));
  const update = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.scheduledUpdate));

  const openAgent = (task: string, post?: SocialQueuedPost) => {
    const project = rows.find(row => row.id === post?.id)?.automation?.project;
    return hostApi.openNewSession({
      prompt: `Use the social-posting skill. ${task}${post ? ` Scheduled post ID: ${post.id}.` : ''}`,
      ...(project && accountScope ? { placement: {
        kind: 'exactTarget', serverId: accountScope.serverId, machineId: project.machineId, directory: project.directory,
      } } : {}),
    });
  };

  const publishParts = async (post: SocialQueuedPost, start: number) => {
    const row = rows.find(row => row.id === post.id);
    if (!row) return;
    if (post.account.reconnectRequired) {
      await hostApi.openConnectedAccounts({ service: row.account.service, accountId: row.account.accountId });
      reloadAccounts();
      return;
    }
    const remaining = row.parts.slice(start);
    const parts = draftInput(remaining);
    if (remaining.some(part => part.media?.some(media => !media.artifactId))) {
      // An app page has no workspace. Resolve relative attachments from the saved project in a Session.
      await openAgent(`Review and publish the saved post with post-publish, passing scheduledPostId and startIndex ${start}.`, post);
      return;
    }
    const result = await publish.execute({
      account: row.account, parts, scheduledPostId: row.id, ...(start ? { startIndex: start } : {}),
      ...(row.contentHash === undefined ? {} : { contentHash: row.contentHash }),
    });
    if (result.status === 'success' || result.status === 'error') reloadHistory();
  };

  if (!historyRead || !accountsRead) return <LoadingState title={t('plugins.social.loading', 'Reading Social posts')} />;
  if (historyRead.status === 'rejected' || accountsRead.status === 'rejected') {
    return <ErrorState title={t('plugins.social.readFailed', 'Social posts could not be loaded')} onRetry={retryFailedReads} />;
  }
  const result = publish.execution.status === 'success' ? publish.execution.result : null;
  const unconfirmed = result && typeof result === 'object' && 'status' in result && result.status === 'outcome_unknown';
  const cancelled = cancel.execution.status === 'success' ? cancel.execution.result : null;
  const cleanupFailed = cancelled && typeof cancelled === 'object' && 'automationError' in cancelled;
  return <SocialPostsPage
    accounts={accounts}
    queue={queue}
    published={published}
    clock={{ now, timeZone, locale }}
    networkMark={renderNetworkMark}
    feedback={<>
      {[publish.execution, cancel.execution, reconcile.execution, update.execution].map((execution, index) =>
        execution.status === 'error' || execution.status === 'outcomeUnknown'
          ? <ErrorState key={index} layout="line" title={execution.message} details={execution.code} /> : null)}
      {unconfirmed ? <Text tone="warning" value={t('plugins.social.publish.unconfirmed', 'The network did not confirm the post. Check the profile before trying again.')} /> : null}
      {cleanupFailed ? <Text tone="warning" value={t('plugins.social.cancel.cleanup', 'Post cancelled. The schedule could not be disabled in Automations.')} /> : null}
    </>}
    intents={{
      draftWithAgent: () => openAgent('Draft a social post for my review.'),
      editWithAgent: post => openAgent('Review and edit this scheduled post.', post),
      reschedule: post => openAgent('Help me reschedule this missed post.', post),
      relinkFile: post => openAgent('Help me relink the missing attachment for this post.', post),
      saveScheduled: async (post, patch) => {
        const row = rows.find(row => row.id === post.id);
        if (!row) return false;
        const result = await update.execute({ account: row.account, scheduledPostId: row.id,
          ...(patch.parts === undefined ? {} : { parts: draftInput(patch.parts) }),
          ...(patch.scheduledAt === undefined ? {} : { scheduledAt: patch.scheduledAt }),
        });
        if (result.status === 'success') reloadHistory();
        return result.status === 'success';
      },
      reconcile: async (post, resolution) => {
        const row = rows.find(row => row.id === post.id);
        if (!row) return false;
        const result = await reconcile.execute({ account: row.account, scheduledPostId: row.id, resolution });
        if (result.status === 'success' || result.status === 'error') reloadHistory();
        return result.status === 'success';
      },
      postNow: post => publishParts(post, 0),
      postTheRest: post => post.attention?.kind === 'partial' && publishParts(post, post.attention.failedIndex),
      cancel: async post => {
        const result = await cancel.execute({ scheduledPostId: post.id });
        if (result.status === 'success' || result.status === 'error') reloadHistory();
      },
      verifyOnProfile: post => post.attention?.kind === 'notConfirmed' && post.attention.profileUrl && hostApi.openExternalLink(post.attention.profileUrl),
      openLink: url => hostApi.openExternalLink(url),
      replyWithAgent: (reply, post) => openAgent(`Draft a reply to ${reply.id} on post ${post.id} for my review.`),
      renderPublishedReplies: post => <PublishedReplies key={`${post.account.network}:${post.account.id}:${post.id}`} host={hostApi} post={post} />,
      openSettings: () => hostApi.openSurface(socialRef(SOCIAL_SETTINGS_PAGE)),
    }}
  />;
});

export default renderSurface;
