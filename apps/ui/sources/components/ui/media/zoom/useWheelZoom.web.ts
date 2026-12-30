import * as React from 'react';

import { attachWheelZoom, type WheelZoomHandlers, type WheelZoomTarget } from './wheelZoom';

function isWheelZoomTarget(value: unknown): value is WheelZoomTarget {
    if (value === null || typeof value !== 'object') return false;
    return 'addEventListener' in value && typeof value.addEventListener === 'function'
        && 'removeEventListener' in value && typeof value.removeEventListener === 'function'
        && 'getBoundingClientRect' in value && typeof value.getBoundingClientRect === 'function';
}

/** No target: the content below scrolls itself (a document), so its wheel is left alone. */
export function useWheelZoom(target: React.RefObject<unknown> | null, handlers: WheelZoomHandlers): void {
    const latest = React.useRef(handlers);
    latest.current = handlers;
    React.useEffect(() => {
        const node = target?.current;
        if (!isWheelZoomTarget(node)) return;
        return attachWheelZoom(node, {
            onZoom: (factor, focal) => latest.current.onZoom(factor, focal),
            onPan: (delta) => latest.current.onPan(delta),
            plainWheel: () => latest.current.plainWheel(),
        });
    }, [target]);
}
