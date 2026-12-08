import * as React from 'react';

/** A retained Provider surface reads once per open and scoped request, even if focus leaves and returns. */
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

        let current = true;
        const previous = settledRead.current;
        if (previous?.read !== read || previous.key !== readKey) {
            void read().then(settled => {
                if (current && settled) settledRead.current = { read, key: readKey };
            });
        }
        return () => {
            current = false;
            // An interrupted refresh still needs to finish when the surface returns.
            if (cancel()) settledRead.current = null;
        };
    }, [active, cancel, open, read, readKey]);
}
