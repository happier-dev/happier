import * as React from 'react';

/**
 * A retained Provider surface reads once per open and scoped request, even if focus leaves and returns.
 * A new `readKey` asks for another read of the same scope: the reader decides whether a read it already
 * started serves it, so the key never interrupts one.
 */
export function useProviderReadOnOpen(
    open: boolean,
    active: boolean,
    read: () => Promise<boolean>,
    cancel: () => boolean,
    readKey?: object,
): void {
    const settledRead = React.useRef<{ read: typeof read; key: typeof readKey } | null>(null);
    React.useEffect(() => {
        if (!open) settledRead.current = null;
        if (!open || !active) return;
        // An interrupted refresh still needs to finish when the surface returns.
        return () => { if (cancel()) settledRead.current = null; };
    }, [active, cancel, open, read]);
    React.useEffect(() => {
        if (!open || !active) return;
        let current = true;
        const previous = settledRead.current;
        if (previous?.read !== read || previous.key !== readKey) {
            void read().then(settled => {
                if (current && settled) settledRead.current = { read, key: readKey };
            });
        }
        return () => { current = false; };
    }, [active, open, read, readKey]);
}
