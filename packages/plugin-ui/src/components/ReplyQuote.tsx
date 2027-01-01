import type { ReactElement, ReactNode } from 'react';

import { useOptionalHappierUiPalette, useOptionalHappierUiTypography } from '../environment/context.js';
import { HappierReplyQuote, type HappierReplyQuoteSource, type HappierReplyQuoteTextProps } from '../presentation/content/ReplyQuote.js';
import { HappierText } from '../presentation/text/Text.js';
import { resolveHappierTypeRoleStyle } from '../presentation/text/typeRole.js';
import { Markdown } from './Content.js';
import { Icon, type IconName } from './Icon.js';
import { usePluginTheme } from './PluginUiProvider.js';

export type ReplyQuoteProps = Readonly<{
  testID?: string;
  kind: 'message' | 'doc_passage' | 'task';
  source: HappierReplyQuoteSource;
  /**
   * `passage`: the quoted words alone, in their own filled box, where your surface already names the source.
   * `full`: the author over their whole words, formatted as they were written, for something made from what several people said.
   */
  form?: 'reply' | 'passage' | 'full';
  /** `full` only: the author's face beside their words (an `Avatar`). */
  leading?: ReactNode;
  /** `full` only: one control at the quote's end, such as leaving it out. */
  trailing?: ReactNode;
}>;

/** Words somebody said here need no mark: their name says whose they are. */
const sourceMarks = { message: null, doc_passage: 'file', task: 'issue' } satisfies Record<ReplyQuoteProps['kind'], IconName | null>;

/** Source reads and routing stay with the author; the host owns the quote's presentation. */
export function ReplyQuote(props: ReplyQuoteProps): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const mark = sourceMarks[props.kind];
  return <HappierReplyQuote testID={props.testID} source={props.source} Text={QuoteText} form={props.form} trailing={props.trailing}
    leading={props.form === 'full' ? props.leading : mark ? <Icon name={mark} size="small" tone="secondary" /> : undefined}
    words={props.form === 'full' && props.source.state === 'available'
      ? <Markdown value={props.source.text} testID={props.testID ? `${props.testID}.text` : undefined} /> : undefined}
    colors={{ text: theme.colors.text, secondaryText: theme.colors.secondaryText, border: theme.colors.divider, focus: theme.colors.focus,
      passage: palette?.inset ?? theme.colors.surface }} />;
}

function QuoteText(props: HappierReplyQuoteTextProps): ReactElement {
  const theme = usePluginTheme();
  const typography = useOptionalHappierUiTypography();
  return <HappierText testID={props.testID} numberOfLines={props.numberOfLines} style={[
    resolveHappierTypeRoleStyle(props.role === 'words' ? 'reading' : props.role === 'author' ? 'label' : 'meta', theme, typography,
      props.role === 'source' || props.role === 'author' ? 'semiBold' : undefined),
    { color: props.color }, props.style,
  ]}>{props.children}</HappierText>;
}
