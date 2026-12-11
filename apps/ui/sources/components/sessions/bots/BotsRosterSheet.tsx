import * as React from 'react';
import { useWindowHeight } from '@/utils/platform/useWindowHeight';

import type { CustomModalInjectedProps } from '@/modal/types';

import { BotsPopoverContent } from './BotsPopoverContent';

/** The same roster as the rail's popover, as a bottom sheet where there is no rail (phones, narrow windows). */
export function BotsRosterSheet(props: CustomModalInjectedProps) {
  const height = useWindowHeight();
  return (
    <BotsPopoverContent
      close={props.onClose}
      maxHeight={Math.round(height * 0.8)}
      presentation="sheet"
    />
  );
}
