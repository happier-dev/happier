import * as React from 'react';
import { resolveFloatingWindowRect, useFloatingWindowPointerGesture, type FrameRect } from '@happier-dev/plugin-ui/presentation';

import type { NewSessionDockMove, NewSessionDockMoveFrameProps } from './newSessionDockMove';

export type { NewSessionDockMove } from './newSessionDockMove';

/** A dock dropped this close to its seat goes back into it. */
const SEAT_SNAP_PX = 16;

const translate = (x: number, y: number) => `translate3d(${x}px, ${y}px, 0)`;

/**
 * Moves the open dock by the space above its card (the draft's name and status lines), with the floating window
 * gesture Side Chat moves by. The position is an offset from the seat, so the card keeps its place from page to page
 * and still grows upward from its own bottom edge. A double click on that space returns it to its seat.
 */
export function NewSessionDockMoveFrame(props: NewSessionDockMoveFrameProps): React.ReactNode {
    const { enabled, seat, available, onMove, onLifted } = props;
    const frame = React.useRef<HTMLDivElement>(null);
    const geometry = {
        availableRect: available,
        // The whole dock stays in the window: its card has the field and its name line the way out.
        minWidth: seat.width, minHeight: seat.height, headerHeight: seat.height,
    };
    const rect = resolveFloatingWindowRect({ ...geometry, rect: { ...seat, x: seat.x + (props.offset?.x ?? 0), y: seat.y + (props.offset?.y ?? 0) } });
    const paint = (next: FrameRect) => {
        if (frame.current) frame.current.style.transform = translate(next.x - seat.x, next.y - seat.y);
    };
    const gesture = useFloatingWindowPointerGesture({
        onPreview: (next) => {
            paint(next);
            onLifted(true);
        },
        onRelease: (next, changed) => {
            onLifted(false);
            if (!changed) return;
            const x = next.x - seat.x;
            const y = next.y - seat.y;
            const home = Math.abs(x) <= SEAT_SNAP_PX && Math.abs(y) <= SEAT_SNAP_PX;
            paint(home ? seat : next);
            onMove(home ? null : { x, y });
        },
        onCancel: () => {
            paint(rect);
            onLifted(false);
        },
    });
    const isHandle = (target: EventTarget) => enabled && target instanceof Element
        && !(props.cardRef.current instanceof Element && props.cardRef.current.contains(target))
        && !target.closest('button, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"], [role="link"], [role="separator"], a, input, textarea, [contenteditable="true"]');
    // A render while the pointer is down (the draft saving) keeps the dragged place.
    const drawn = gesture.activeRect ?? rect;
    const moved = enabled && (props.offset !== null || gesture.activeRect !== undefined);
    return (
        <div
            ref={frame}
            onPointerDown={(event) => { if (isHandle(event.target)) gesture.start(event, 'move', () => ({ ...geometry, rect })); }}
            onPointerMove={(event) => {
                gesture.move(event);
                event.currentTarget.style.cursor = isHandle(event.target) ? 'grab' : '';
            }}
            onPointerUp={gesture.finish}
            onPointerCancel={gesture.cancel}
            onLostPointerCapture={gesture.cancel}
            onDoubleClick={(event) => { if (props.offset && isHandle(event.target)) onMove(null); }}
            style={{
                display: 'flex', flexDirection: 'column', position: 'relative', maxWidth: '100%',
                ...(enabled ? null : { width: '100%' }),
                transform: moved ? translate(drawn.x - seat.x, drawn.y - seat.y) : undefined,
            }}
        >
            {props.children}
        </div>
    );
}
