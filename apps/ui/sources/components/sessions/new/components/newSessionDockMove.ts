import type * as React from 'react';
import type { View } from 'react-native';
import { resolveFloatingWindowRect, type FrameRect } from '@happier-dev/plugin-ui/presentation';

/** How far the person moved the open dock from its seat. Null: it rests in its seat. */
export type NewSessionDockMove = Readonly<{ x: number; y: number }>;

export function resolveNewSessionDockMoveGeometry(seat: FrameRect, availableRect: FrameRect, offset: NewSessionDockMove | null) {
    // The entire dock remains reachable, including its composer card and the controls on its name line.
    const bounds = { availableRect, minWidth: seat.width, minHeight: seat.height, headerHeight: seat.height };
    const rect = offset === null ? seat : resolveFloatingWindowRect({
        ...bounds,
        rect: { ...seat, x: seat.x + offset.x, y: seat.y + offset.y },
    });
    return { ...bounds, rect };
}

export type NewSessionDockMoveFrameProps = Readonly<{
    /** A desktop web dock. A phone's dock spans the window and has nowhere to go. */
    enabled: boolean;
    /** The resting position and settled drag geometry, both in window coordinates. */
    seat: FrameRect;
    geometry: ReturnType<typeof resolveNewSessionDockMoveGeometry>;
    offset: NewSessionDockMove | null;
    /** The composer card: a press there edits the draft and never moves the dock. */
    cardRef: React.RefObject<View | Element | null>;
    onMove: (offset: NewSessionDockMove | null) => void;
    /** The dock has left its seat under the pointer, or the drag has ended. */
    onLifted: (lifted: boolean) => void;
    children: React.ReactNode;
}>;
