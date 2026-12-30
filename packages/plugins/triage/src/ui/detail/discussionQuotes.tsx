import * as React from 'react';
import { Avatar, ReplyQuote, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';

/** What somebody said, under their face and name: the same in a new task and in the saved one. */
export function TriageDiscussionQuote(props: Readonly<{
  author: string; authorAccountId?: string; words: string; trailing?: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const viewerAccountId = useSurfaceContext().accountScope?.accountId;
  const label = props.authorAccountId !== undefined && props.authorAccountId === viewerAccountId
    ? text('plugins.triage.surface.row.you', 'You') : props.author;
  return <ReplyQuote kind="message" form="full" leading={<Avatar name={label} accountId={props.authorAccountId} />}
    source={{ state: 'available', label, text: props.words }} trailing={props.trailing} />;
}
