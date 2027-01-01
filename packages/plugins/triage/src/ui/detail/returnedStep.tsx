import * as React from 'react';
import { PinnedLeadAction, Row, Stack } from '@happier-dev/plugin-ui';

const SHARE = Object.freeze({ flexBasis: 0 });
const OWN_ROW = Object.freeze({ flexBasis: '100%' });

/** One step under returned work: in a phone's column two steps share its width (lab 13-8). One that only leads elsewhere
 * stands below them on its own row, as wide as its words. */
export function TriageReturnedStep({ narrow, below, children }: Readonly<{ narrow: boolean | undefined; below?: boolean; children: React.ReactElement }>): React.ReactElement {
  if (narrow !== true) return children;
  return below === true ? <Row style={OWN_ROW}>{children}</Row>
    : <Stack grow style={SHARE}><PinnedLeadAction>{children}</PinnedLeadAction></Stack>;
}
