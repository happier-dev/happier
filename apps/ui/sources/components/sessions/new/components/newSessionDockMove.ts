import type * as React from 'react';
import type { View } from 'react-native';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';

/** How far the person moved the open dock from its seat. Null: it rests in its seat. */
export type NewSessionDockMove = Readonly<{ x: number; y: number }>;

export type NewSessionDockMoveFrameProps = Readonly<{
    /** A desktop web dock. A phone's dock spans the window and has nowhere to go. */
    enabled: boolean;
    /** Where the dock rests, and the space it may be moved in, both in window coordinates. */
    seat: FrameRect;
    available: FrameRect;
    offset: NewSessionDockMove | null;
    /** The composer card: a press there edits the draft and never moves the dock. */
    cardRef: React.RefObject<View | Element | null>;
    onMove: (offset: NewSessionDockMove | null) => void;
    /** The dock has left its seat under the pointer, or the drag has ended. */
    onLifted: (lifted: boolean) => void;
    children: React.ReactNode;
}>;
