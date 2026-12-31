import * as React from 'react';
import { PinnedLeadAction, Stack } from '@happier-dev/plugin-ui';

const SHARE = Object.freeze({ flexBasis: 0 });

/** One step under returned work: in a phone's column the steps share its width (lab 13-8). */
export function TriageReturnedStep({ narrow, children }: Readonly<{ narrow: boolean | undefined; children: React.ReactElement }>): React.ReactElement {
  return narrow !== true ? children : <Stack grow style={SHARE}><PinnedLeadAction>{children}</PinnedLeadAction></Stack>;
}
