import * as React from 'react';

/** The open Steps controls publish their buffered edits before the repository editor reads its draft for Save. */
export const RepositoryWorkflowSaveBuffers = React.createContext<Readonly<{
    field: React.RefObject<(() => boolean) | null>;
    code: React.RefObject<(() => Promise<void>) | null>;
}> | null>(null);
