import { useCallback, useState } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { Button, ErrorState, Item, ItemGroup, LoadingState, Row, Stack, TextField, useExecutePluginAction, usePluginTranslation } from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS } from '../../actionIds.js';
import type { Replies } from '../../providers/contract.js';
import type { SocialPublishedPost } from '../model.js';
import { providerOperand, socialRef, useSocialRead } from '../surfaceData.js';

export function PublishedReplies({ host, post }: { host: PluginUiHostApi; post: SocialPublishedPost }) {
  const t = usePluginTranslation();
  const title = t('plugins.social.detail.replies', 'Replies');
  const { network, id: accountId, service, constraints } = post.account;
  const account = { service: service ?? socialRef(network), accountId };
  const readable = constraints?.replyReadSupported !== false;
  const read = useCallback(async (host: PluginUiHostApi, signal?: AbortSignal, cursor?: string) => {
    if (!readable) return { items: [], nextCursor: null };
    return await host.executeAction(socialRef(SOCIAL_ACTIONS.repliesList), {
      ...providerOperand({ service: service ?? socialRef(network), accountId }), postId: post.id, ...(cursor ? { cursor } : {}),
    }, { signal, machineAvailability: 'current' }) as Replies;
  }, [service, network, accountId, post.id, readable]);
  const [first, reload] = useSocialRead(host, read);
  const [more, setMore] = useState<{ first: typeof first; page: Replies }>();
  const [moreFailed, setMoreFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [comment, setComment] = useState<string>();
  const [text, setText] = useState('');
  const reply = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.reply));
  const page = more && more.first === first ? more.page : first?.status === 'fulfilled' ? first.value : undefined;
  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const next = await read(host, undefined, page.nextCursor);
      setMore({ first, page: { ...next, items: [...page.items, ...next.items] } });
    } catch { setMoreFailed(true); }
    finally { setLoadingMore(false); }
  };
  if (!readable) return <ItemGroup title={title}
    description={t('plugins.social.replies.scope', 'This connection cannot read comments. Open the post to see the conversation.')} />;
  if (!first) return <LoadingState title={title} layout="line" />;
  if (first.status === 'rejected') return <ItemGroup title={title}>
    <ErrorState layout="line" title={t('plugins.social.replies.error', 'Could not load replies')} onRetry={reload} />
  </ItemGroup>;
  const state = reply.execution;
  const busy = state.status === 'pending';
  return <ItemGroup title={title} surface="none" description={page?.items.length ? undefined : t('plugins.social.detail.replies.none', 'No replies yet.')}>
    {page?.items.map(item => <Stack key={item.id} gap="small">
      <Item title={item.author} subtitle={item.text} subtitleNumberOfLines={4}
        accessory={constraints?.replyWriteSupported === false || comment === item.id ? undefined : <Button
          title={t('plugins.social.reply.start', 'Reply')} variant="secondary" size="small"
          onPress={() => { setComment(item.id); setText(''); }} />} />
      {comment === item.id && <Stack gap="small">
        <TextField label={t('plugins.social.reply.text', 'Your reply')} value={text} onChange={setText} multiline />
        <Row gap="small">
          <Button title={t('plugins.social.reply.send', 'Send reply')} disabled={busy || !text.trim()} onPress={async () => {
            const result = await reply.execute({ ...providerOperand(account), postId: post.id, parentCommentId: item.id, part: { text } });
            if (result.status === 'success') { setComment(undefined); reload(); }
          }} />
          <Button title={t('plugins.social.reply.cancel', 'Cancel')} variant="plain" disabled={busy} onPress={() => setComment(undefined)} />
        </Row>
      </Stack>}
    </Stack>)}
    {page?.nextCursor && <Button title={t('plugins.social.reply.more', 'Load more replies')} variant="secondary" disabled={loadingMore} onPress={loadMore} />}
    {moreFailed && <ErrorState layout="line" title={t('plugins.social.replies.moreFailed', 'Could not load more replies')} />}
    {(state.status === 'error' || state.status === 'outcomeUnknown') && <ErrorState layout="line" title={state.message} details={state.code} />}
  </ItemGroup>;
}
