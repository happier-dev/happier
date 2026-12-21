import { Platform } from 'react-native';

export type ScmReviewViewabilityConfig = Readonly<{
    enabled: boolean;
    aheadCount: number;
    behindCount: number;
    debounceMs: number;
}>;

const WEB_PREFETCH = Object.freeze({ enabled: true, aheadCount: 14, behindCount: 8, debounceMs: 150 });
const NATIVE_PREFETCH = Object.freeze({ enabled: true, aheadCount: 8, behindCount: 4, debounceMs: 150 });

export function useScmReviewViewabilityConfig(): ScmReviewViewabilityConfig {
    return Platform.OS === 'web' ? WEB_PREFETCH : NATIVE_PREFETCH;
}
