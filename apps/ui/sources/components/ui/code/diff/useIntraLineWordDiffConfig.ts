import * as React from 'react';

import { useSetting } from '@/sync/store/settingsReadHooks';

export const INTRA_LINE_WORD_DIFF_LIMITS = Object.freeze({ maxLines: 2_000, maxPairs: 500, maxLineLength: 800 });

export type IntraLineWordDiffConfig = Readonly<{
    enabled: boolean;
    maxLines: number;
    maxLineLength: number;
    maxPairs: number;
}>;

export function useIntraLineWordDiffConfig(): IntraLineWordDiffConfig {
    const enabled = useSetting('filesDiffIntraLineWordDiffEnabled') === true;
    return React.useMemo(() => ({ enabled, ...INTRA_LINE_WORD_DIFF_LIMITS }), [enabled]);
}
