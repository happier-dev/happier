import * as React from 'react';
import { createSplitCanvasPersistenceSnapshot } from '../model/splitCanvasPersistence';
import type {
    SplitCanvasPersistenceSnapshot,
    SplitCanvasState,
} from '../model/splitCanvasTypes';

export function useSplitCanvasPersistence<TLeafPayload>(input: Readonly<{
    state: SplitCanvasState<TLeafPayload>;
    onPersist: (snapshot: SplitCanvasPersistenceSnapshot<TLeafPayload>) => void;
    enabled?: boolean;
}>): SplitCanvasPersistenceSnapshot<TLeafPayload> {
    const { state, enabled } = input;
    const onPersistRef = React.useRef(input.onPersist);
    onPersistRef.current = input.onPersist;
    const snapshot = React.useMemo(() => createSplitCanvasPersistenceSnapshot(state), [state]);
    const lastPersistedRef = React.useRef<SplitCanvasPersistenceSnapshot<TLeafPayload> | null>(null);

    React.useEffect(() => {
        if (enabled === false) return;
        if (lastPersistedRef.current === snapshot) return;
        lastPersistedRef.current = snapshot;
        onPersistRef.current(snapshot);
    }, [enabled, snapshot]);

    return snapshot;
}
