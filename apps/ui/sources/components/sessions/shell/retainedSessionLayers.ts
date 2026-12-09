/**
 * Thin re-export of the canonical hidden Session layer retention helpers owned by
 * `sync/engine/sessions/sessionTranscriptRetention.ts`, so mounted hidden layers and
 * transcript retention share one owner and budget.
 */
export {
    readRetainedSessionLayerKeepCount,
    selectUnmountedHiddenSessionLayers,
} from '@/sync/engine/sessions/sessionTranscriptRetention';
