import { EXTERNAL_SESSION_READ_DIAGNOSTIC_MAX_POSITIONS } from '@happier-dev/protocol/sessions/external/secureRefreshV1';

import type { AgentExternalSessionsReadAfterDiagnostic } from '../../externalSessions.js';

export const NON_TRANSCRIPT_RECORD_SKIPPED_DIAGNOSTIC_CODE = 'non_transcript_record_skipped';

/** Preserve the observed count even when the source has no positions or the sample is full. */
export function createExternalSessionNonTranscriptDiagnostic(
    positions: readonly number[],
    count = positions.length,
): AgentExternalSessionsReadAfterDiagnostic {
    return {
        code: NON_TRANSCRIPT_RECORD_SKIPPED_DIAGNOSTIC_CODE,
        severity: 'benign',
        count,
        positions: positions.slice(0, EXTERNAL_SESSION_READ_DIAGNOSTIC_MAX_POSITIONS),
    };
}
