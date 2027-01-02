import * as React from 'react';

import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';

/**
 * Whether the sources of an Inbox number are still read for the first time on this sign-in, so the number only grows.
 * Settled sources read again (a new approval's text, a retry): that takes no number away.
 */
export function useInboxFirstRead(reading: boolean): boolean {
    const lifetime = useActiveServerAccountScopeLifetime();
    const settledFor = React.useRef<typeof lifetime | undefined>(undefined);
    if (!reading) settledFor.current = lifetime;
    return reading && settledFor.current !== lifetime;
}
