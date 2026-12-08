export type DemoClock = Readonly<{
    now(): number;
    setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
    clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}>;

type Step = Readonly<{ atMs: number; apply(): void }>;

export function createTurnPlayer(clock: DemoClock, still = false) {
    type Track = { startedAt: number; steps: readonly Step[]; next: number; timer?: ReturnType<typeof setTimeout> };
    const tracks = new Map<string, Track>();

    function cancel(key: string): void {
        const track = tracks.get(key);
        if (!track) return;
        tracks.delete(key);
        if (track.timer !== undefined) clock.clearTimeout(track.timer);
    }

    function advance(key: string, track: Track, elapsed: number): void {
        while (tracks.get(key) === track) {
            const step = track.steps[track.next];
            if (!step) {
                tracks.delete(key);
                return;
            }
            if (step.atMs > elapsed) {
                track.timer = clock.setTimeout(() => {
                    track.timer = undefined;
                    advance(key, track, clock.now() - track.startedAt);
                }, Math.max(0, track.startedAt + step.atMs - clock.now()));
                return;
            }
            track.next++;
            step.apply();
        }
    }

    return {
        play(key: string, steps: readonly Step[]): void {
            cancel(key);
            const track: Track = { startedAt: clock.now(), steps, next: 0 };
            tracks.set(key, track);
            advance(key, track, still ? Infinity : 0);
        },
        materialize(key: string): void {
            const track = tracks.get(key);
            if (!track) return;
            if (track.timer !== undefined) clock.clearTimeout(track.timer);
            track.timer = undefined;
            advance(key, track, Infinity);
        },
        cancel,
    };
}
