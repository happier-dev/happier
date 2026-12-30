import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import type * as React from 'react';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { Modal } from '@/modal';
import type { CustomModalComponentType, CustomModalShowConfig } from '@/modal/types';

/** The Share control (or the ⋯ holding "Share…") the sheet hangs from on wide layouts. */
export type ShareSheetAnchor = PopoverAnchor;

/**
 * How every share sheet opens, decided once: on desktop and tablet the card hangs from the Share control
 * that opened it as an anchored popover with a small arrow to that control (below it, staying in the window); on a phone it is a bottom sheet.
 * Without an anchor it stays a centred card. Each thing's sheet supplies only its body, title and subtitle.
 * A sheet hung from its control is as tall as what it holds: it grows downward in place as suggestions appear and
 * keeps the tallest height it has shown, so narrowing a search never pulls it out from under the pointer. A centred
 * card would move as it grew, so it opens at its full height and keeps it. A short notice that has no search passes
 * `fit: 'content'` to size to its content even when centred. Returns the modal id, so an opener that unmounts can
 * close its sheet.
 */
export function presentShareSheet<C extends CustomModalComponentType<any>>(params: Readonly<{
    component: C;
    props: CustomModalShowConfig<C>['props'];
    title: string;
    subtitle?: React.ReactNode;
    testID: string;
    anchor?: ShareSheetAnchor;
    fit?: 'content';
    onDismissRequest?: CustomModalShowConfig<C>['onDismissRequest'];
}>): string {
    const chrome = createAnchoredSheetChrome(params);
    return Modal.show({
        component: params.component,
        props: params.props,
        // A share sheet is a dialog's width (the lab's 452 popover): the add field, a roster row and its level fit it.
        chrome: { ...chrome, anchorRole: 'pointing', dimensions: { ...chrome.dimensions, width: HAPPIER_PAGE_METRICS.dialogWidthPx.default },
            scrollHost: params.fit === 'content' ? 'bounded' : 'body-unless-anchored' },
        closeOnBackdrop: true,
        onDismissRequest: params.onDismissRequest,
    } as CustomModalShowConfig<C>);
}

