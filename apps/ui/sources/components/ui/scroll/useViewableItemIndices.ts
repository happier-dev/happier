import * as React from 'react';

import { createAdvancedDebounce } from '@/utils/timing/debounce';

export function useViewableItemIndices(input: Readonly<{
    enabled: boolean;
    debounceMs: number;
}>) {
    const enabled = input.enabled === true;
    const debounceMs = React.useMemo(() => {
        const raw = typeof input.debounceMs === 'number' && Number.isFinite(input.debounceMs) ? input.debounceMs : 0;
        return Math.max(0, Math.floor(raw));
    }, [input.debounceMs]);

    const [viewableIndices, setViewableIndices] = React.useState<readonly number[]>([]);
    const commit = React.useCallback((indices: readonly number[]) => {
        setViewableIndices((prev) => {
            if (prev.length === indices.length) {
                let same = true;
                for (let i = 0; i < prev.length; i++) {
                    if (prev[i] !== indices[i]) {
                        same = false;
                        break;
                    }
                }
                if (same) return prev;
            }
            return indices;
        });
    }, []);

    const debouncedCommit = React.useMemo(() => {
        return createAdvancedDebounce<readonly number[]>(
            (indices) => commit(indices),
            { delay: debounceMs, immediateCount: 1 },
        );
    }, [commit, debounceMs]);
    React.useEffect(() => () => debouncedCommit.cancel(), [debouncedCommit]);

    const onViewableItemsChanged = React.useCallback((info: any) => {
        if (!enabled) return;
        const viewableItems = Array.isArray(info?.viewableItems) ? info.viewableItems : [];
        const indices: number[] = [];
        for (const item of viewableItems) {
            const index = item?.index;
            if (typeof index === 'number' && Number.isFinite(index)) {
                indices.push(index);
            }
        }
        indices.sort((a, b) => a - b);
        if (indices.length > 1) {
            let write = 1;
            for (let i = 1; i < indices.length; i += 1) {
                if (indices[i] !== indices[write - 1]) {
                    indices[write] = indices[i]!;
                    write += 1;
                }
            }
            indices.length = write;
        }
        debouncedCommit.debounced(indices);
    }, [debouncedCommit, enabled]);

    return { viewableIndices, onViewableItemsChanged };
}
