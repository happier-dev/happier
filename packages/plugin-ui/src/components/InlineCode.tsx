import type { ReactElement, ReactNode } from 'react';

import { HappierInlineCode } from '../presentation/text/InlineCode.js';

export type InlineCodeProps = Readonly<{
  /** The command, flag or identifier itself; it is never translated. */
  children: ReactNode;
  testID?: string;
}>;

/**
 * A command, flag or identifier inside a sentence, set in the same chip Happier's own guidance draws
 * ("Run `happier` on that computer"). Place it inside a `Text` or a rich `ItemGroup` description; the
 * prose around it stays localized.
 */
export function InlineCode(props: InlineCodeProps): ReactElement {
  return (
    <HappierInlineCode {...(props.testID === undefined ? {} : { testID: props.testID })}>
      {props.children}
    </HappierInlineCode>
  );
}
