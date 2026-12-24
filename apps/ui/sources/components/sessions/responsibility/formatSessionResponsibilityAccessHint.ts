import type { SessionResponsibilityCandidateV1 } from '@happier-dev/protocol/sessions/access/sessionResponsibilityV1';

import { projectSessionAccessLevelLabel } from '@/components/sessions/access/projectSessionAccessLevelLabel';

/** Bounded access context shared by current-reader pickers; never names the grant source. */
export function formatSessionResponsibilityAccessHint(
    hint: SessionResponsibilityCandidateV1['accessHint'],
): string | null {
    return hint ? projectSessionAccessLevelLabel(hint) : null;
}
