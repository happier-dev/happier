import * as React from 'react';

import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { IconLabelScaleProvider } from './iconLabelScale';

/** Holds the icons drawn beside a label (a button's leading or trailing mark), so they grow with the label's text. */
export function IconsBesideLabel(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    return <IconLabelScaleProvider value={useResolvedUiTextScale()}>{props.children}</IconLabelScaleProvider>;
}
