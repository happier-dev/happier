import * as React from 'react';
import { Avatar, ReplyQuote } from '@happier-dev/plugin-ui';

/** What somebody said, under their face and name: the same in a new task and in the saved one. */
export function TriageDiscussionQuote(props: Readonly<{ author: string; words: string; trailing?: React.ReactNode }>): React.ReactElement {
  return <ReplyQuote kind="message" form="full" leading={<Avatar name={props.author} />}
    source={{ state: 'available', label: props.author, text: props.words }} trailing={props.trailing} />;
}
