import type { ArtifactCoverAddress, ArtifactCoverFrame, ArtifactCoverRequest } from '@happier-dev/plugin-ui/advanced';

export type { ArtifactCoverAddress } from '@happier-dev/plugin-ui/advanced';

export type ArtifactCoverFiles = Readonly<{
    read(address: ArtifactCoverAddress, signal: AbortSignal): Promise<string | null>;
    write(address: ArtifactCoverAddress, png: string, signal: AbortSignal): Promise<string | null>;
}>;

type Demand<T extends ArtifactCoverRequest> = Readonly<{
    request: T;
    controller: AbortController;
    publish(uri: string | null): void;
}>;

export function createArtifactCoverQueue<T extends ArtifactCoverRequest>(
    files: ArtifactCoverFiles,
    draw: (frames: readonly ArtifactCoverFrame[], signal: AbortSignal, request: T) => Promise<string | null>,
    setFrameNeeded: (needed: boolean) => void,
) {
    type Prepared = NonNullable<Awaited<ReturnType<ArtifactCoverRequest['prepare']>>>;
    const demands = new Set<Demand<T>>();
    const waiting = new Map<Demand<T>, Prepared>();
    let running: Demand<T> | undefined;
    let frameNeeded = false;
    const showFrame = (needed: boolean) => {
        if (frameNeeded === needed) return;
        frameNeeded = needed;
        setFrameNeeded(needed);
    };

    function settle(demand: Demand<T>, uri: string | null) {
        demands.delete(demand);
        if (!demand.controller.signal.aborted) demand.publish(uri);
    }

    async function prepare(demand: Demand<T>) {
        const { request, controller: { signal } } = demand;
        try {
            // The authorized list provides the revision. Only a cache miss needs the Work document.
            const kept = await files.read(request, signal);
            if (signal.aborted) return;
            if (kept) {
                settle(demand, kept);
                return;
            }
            const prepared = await request.prepare(signal);
            if (signal.aborted) return;
            if (prepared) {
                waiting.set(demand, prepared);
                next();
                return;
            }
        } catch {
            // Leave the card's tiles when the document is no longer available.
        }
        settle(demand, null);
    }

    async function run(demand: Demand<T>, prepared: Prepared) {
        const { request, controller: { signal } } = demand;
        let uri: string | null = null;
        try {
            const frames = typeof prepared === 'function' ? prepared() : prepared;
            if (frames.length) {
                showFrame(true);
                const png = await draw(frames, signal, request);
                if (png && !signal.aborted) uri = await files.write(request, png, signal);
            }
        } catch {
            // A failed render or save leaves the card's tiles.
        }
        settle(demand, uri);
    }

    function next() {
        if (running) return;
        const entry = waiting.entries().next().value;
        if (!entry) {
            showFrame(false);
            return;
        }
        const [demand, prepared] = entry;
        waiting.delete(demand);
        running = demand;
        void run(demand, prepared).finally(() => {
            if (running !== demand) return;
            running = undefined;
            next();
        });
    }

    return {
        request(request: T, publish: Demand<T>['publish']): () => void {
            const demand: Demand<T> = { request, publish, controller: new AbortController() };
            demands.add(demand);
            void prepare(demand);
            return () => {
                demands.delete(demand);
                waiting.delete(demand);
                demand.controller.abort();
            };
        },
        clear() {
            for (const demand of demands) demand.controller.abort();
            demands.clear();
            waiting.clear();
            running = undefined;
            showFrame(false);
        },
    };
}
