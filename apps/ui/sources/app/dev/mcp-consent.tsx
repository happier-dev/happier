import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const McpOAuthConsentSpecimen = retryableLazy(() => import('@/components/dev/mcpOAuth/McpOAuthConsentSpecimen'));

/** Dev-only specimen of Connect an assistant's consent sheet in each state its hook returns. */
export default function McpOAuthConsentDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><McpOAuthConsentSpecimen /></React.Suspense>;
}
