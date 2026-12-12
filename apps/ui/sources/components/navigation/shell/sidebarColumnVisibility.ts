import * as React from 'react';

/** The shell's list visibility; explicit device choices take precedence over first-use behavior. */
export function useSidebarColumnVisible(
    collapsed: boolean | null,
    rail: boolean,
    hasSession: boolean,
    page: string,
    account: string,
): boolean {
    const [automatic, setAutomatic] = React.useState(() => ({ account, page, open: hasSession }));
    let open = automatic.open;
    if (automatic.account !== account) {
        open = hasSession;
        setAutomatic({ account, page, open });
    } else if (automatic.page !== page) {
        open = open || hasSession;
        setAutomatic({ account, page, open });
    }
    return collapsed === null ? (!rail || open) : !collapsed;
}
