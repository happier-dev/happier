import * as React from 'react';
import { vi } from 'vitest';

type StatusChangeListener = (payload: { status: string; error?: Error }) => void;

export type VideoPlayer = {
    loop: boolean;
    muted: boolean;
    allowsExternalPlayback: boolean;
    timeUpdateEventInterval: number;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    addListener: ReturnType<typeof vi.fn>;
};

function createPlayer(setup?: (player: VideoPlayer) => void): VideoPlayer {
    const listeners: StatusChangeListener[] = [];
    const player: VideoPlayer = {
        loop: false,
        muted: true,
        allowsExternalPlayback: false,
        timeUpdateEventInterval: 0,
        play: vi.fn(),
        pause: vi.fn(),
        addListener: vi.fn((_event: string, listener: StatusChangeListener) => {
            listeners.push(listener);
            return { remove: vi.fn() };
        }),
    };
    setup?.(player);
    return player;
}

/** Like the real hook: one player for as long as the component stands and its source stays the same. */
export function useVideoPlayer(source: unknown, setup?: (player: VideoPlayer) => void): VideoPlayer {
    const key = JSON.stringify(source);
    return React.useMemo(() => createPlayer(setup), [key]);
}

export const VideoView = 'VideoView';
