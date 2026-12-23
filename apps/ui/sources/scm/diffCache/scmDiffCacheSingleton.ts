import { ScmDiffCache } from './scmDiffCache';

// This instance provides the shared storage so Review/file details can reuse cached diffs.
export const scmDiffCache = new ScmDiffCache({
    maxEntries: 30,
    maxTotalBytes: 20 * 1024 * 1024,
    now: () => Date.now(),
});
