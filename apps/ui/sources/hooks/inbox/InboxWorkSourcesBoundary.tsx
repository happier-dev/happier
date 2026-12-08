import type { ReactNode } from 'react';

import { InboxArtifactSourceBoundary } from './useInboxArtifactSource';
import { InboxExecutionRunSourceBoundary } from './useInboxExecutionRunSource';
import { WorkflowAttentionSourceBoundary } from './useWorkflowAttentionSource';

/** Mount above both the app shell and device activity runtimes so they share source readers. */
export function InboxWorkSourcesBoundary({ children }: Readonly<{ children: ReactNode }>) {
    return <InboxArtifactSourceBoundary><WorkflowAttentionSourceBoundary><InboxExecutionRunSourceBoundary>
        {children}
    </InboxExecutionRunSourceBoundary></WorkflowAttentionSourceBoundary></InboxArtifactSourceBoundary>;
}
