import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { isContentFreeWorkerUpdateHeadline } from '@/components/work/status/resolveWorkStatusTone';

import { describeWorkKind } from './workerKindGlyphs';

/** A worker nobody has a name for: its producer's headline, or the kind of worker when that says only the outcome. */
export function workerUpdateFallbackTitle(update: WorkerUpdateV1): string {
    return isContentFreeWorkerUpdateHeadline(update) ? describeWorkKind(update.workerKind) : update.headline;
}
