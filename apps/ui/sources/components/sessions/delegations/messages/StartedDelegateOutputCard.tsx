import * as React from 'react';
import type { DelegateOutputV1 } from '@happier-dev/protocol/messages/structured/delegateOutputV1';

import { useReturnedRunReport } from '@/components/sessions/transcript/source/useCurrentWorkerUpdate';
import { useStructuredFindState } from '@/components/sessions/transcript/structured/structuredFindText';
import { DelegateOutputMessageCard } from './DelegateOutputMessageCard';

/**
 * A background helper's report under the line that started it. Once the report also stands where the helper came
 * back, the start keeps only its line. Find searches this row's report, so a match in it shows the card again.
 */
export function StartedDelegateOutputCard(props: Readonly<{ payload: DelegateOutputV1 }>) {
    const returned = useReturnedRunReport(props.payload.runRef.runId);
    const find = useStructuredFindState();
    return returned && !find.active ? null : <DelegateOutputMessageCard payload={props.payload} />;
}
