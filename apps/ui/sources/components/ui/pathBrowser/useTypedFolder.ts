import * as React from 'react';

import type { LazyDirectoryTreeLoadResult } from '@/hooks/ui/filesystem/lazyDirectoryTreeTypes';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

// A keystroke pause before the Machine is asked, as the path browser's name search waits.
const TYPED_FOLDER_DEBOUNCE_MS = 200;

/**
 * What the Machine says about one typed folder that no listing on the way to it shows (a folder above it lists only
 * its first entries). Reading the folder itself is the only answer that holds at any depth.
 */
export function useTypedFolder(input: Readonly<{
    path: string | null;
    load: (path: string, signal: AbortSignal, callerContext?: ActionExecutorContext) => Promise<LazyDirectoryTreeLoadResult>;
    read: Readonly<{ nonce: number; callerContext?: ActionExecutorContext }>;
}>): LazyDirectoryTreeLoadResult | null {
    const { path, load } = input;
    const readRef = React.useRef(input.read);
    readRef.current = input.read;
    const [answer, setAnswer] = React.useState<Readonly<{ path: string; result: LazyDirectoryTreeLoadResult }> | null>(null);
    React.useEffect(() => {
        if (path === null) return;
        const request = new AbortController();
        const timer = setTimeout(() => {
            load(path, request.signal, readRef.current.callerContext).then(
                result => { if (!request.signal.aborted) setAnswer({ path, result }); },
                (error: unknown) => {
                    if (!request.signal.aborted) setAnswer({ path, result: { ok: false, error: error instanceof Error ? error.message : 'unknown_error' } });
                },
            );
        }, TYPED_FOLDER_DEBOUNCE_MS);
        return () => { clearTimeout(timer); request.abort(); };
    }, [input.read.nonce, load, path]);
    return path !== null && answer?.path === path ? answer.result : null;
}
