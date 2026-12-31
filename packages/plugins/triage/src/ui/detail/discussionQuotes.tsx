import * as React from 'react';
import { Avatar, ReplyQuote, Stack, Surface, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';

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

/** The air the lab gives the card before what follows it: the properties beside a list, the notes on a phone. */
const CARD_BEFORE_FACTS = Object.freeze({ paddingBottom: 6 });
const CARD_BEFORE_NOTES = Object.freeze({ paddingBottom: 16 });

/** The messages a Task was made from, as the card its page opens with until somebody starts it (lab 11-4). */
export function TriageDiscussionQuotesCard({ quotes, accounts, narrow }: Readonly<{
  quotes: readonly Readonly<{ author: string; text: string }>[];
  accounts: ReadonlyMap<string, string> | undefined;
  narrow: boolean;
}>): React.ReactElement {
  return <Stack gap="none" style={narrow ? CARD_BEFORE_NOTES : CARD_BEFORE_FACTS}><Surface tone="inset" padding="medium"><Stack gap="medium">
    {quotes.map((quote, index) => <TriageDiscussionQuote key={index} author={quote.author} authorAccountId={accounts?.get(quote.author)} words={quote.text} />)}
  </Stack></Surface></Stack>;
}
