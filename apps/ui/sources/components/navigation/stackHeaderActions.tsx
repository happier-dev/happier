import * as React from 'react';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import {
    useClaimedStackHeaderActionsEntry,
} from './stackHeaderActionsStore';

export {
    HeaderActionsScope,
    PageActionsLendScope,
    useEnclosingHeaderActionsScope,
    useLentHeaderMenuRows,
    useLentHeaderPrimary,
    usePageActionsLendKey,
    useStackHeaderActionsClaimed,
    useStackHeaderActionsPublisher,
    type LentHeaderMenuRow,
    type LentHeaderPrimary,
} from './stackHeaderActionsStore';

/**
 * The page header's side: claims the route's stack-header actions, or the enclosing pane's lent
 * controls, and returns them to render. `scopeOnly` headers (a Details tab's) never take a route's.
 * `release` gives them back while the header cannot use them (it sits in a read-only snapshot), so
 * the route's own actions bar draws them instead. Lent menu rows come in a `⋯` before the controls (a pane's Close stays outermost), unless
 * the header puts them in its own `⋯` (`drawsMenuRows`), so a page never shows two.
 */
export function useClaimedStackHeaderActions(options?: Readonly<{
    scopeOnly?: boolean;
    release?: boolean;
    /** Take them only while no other header of the page does (a header inside a list that has its own toolbar). */
    yields?: boolean;
    drawsMenuRows?: boolean;
    /** Claim exactly this key (a header over its hosted pages, `PageActionsLendScope`); `null` claims nothing. */
    claimKey?: string | null;
}>): React.ReactNode {
    const entry = useClaimedStackHeaderActionsEntry(options);
    if (!entry) return null;
    const actions = entry.render();
    const menuRows = options?.drawsMenuRows ? null : entry.menuRows;
    if (!menuRows || menuRows.length === 0) return actions;
    return <><PageHeaderMenu testID="lent-header-menu" actions={menuRows} />{actions}</>;
}
