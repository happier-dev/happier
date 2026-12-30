import * as React from 'react';

import type { CaretRect, UseTextInputCaretRectInput } from './useTextInputCaretRect.types';

/** Editor geometry is already in the coordinate space used by the popup. */
export function useTextInputCaretRect(input: UseTextInputCaretRectInput): CaretRect | null {
    const { inputRef, selection, enabled = true } = input;
    const [rect, setRect] = React.useState<CaretRect | null>(null);
    const lastRect = React.useRef<CaretRect | null>(null);

    React.useEffect(() => {
        const handle = enabled ? inputRef.current : null;
        const read = () => {
            const next = handle?.getCaretRect?.() ?? null;
            const previous = lastRect.current;
            if (previous === next || (
                previous && next
                && previous.left === next.left
                && previous.top === next.top
                && previous.height === next.height
            )) return;
            lastRect.current = next;
            setRect(next);
        };

        read();
        return handle?.subscribeCaretRect?.(read);
    }, [inputRef, selection?.start, selection?.end, enabled]);

    return enabled ? rect : null;
}
