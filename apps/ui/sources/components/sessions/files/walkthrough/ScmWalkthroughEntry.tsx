import * as React from 'react';

import { SessionPaneLazyLoader } from '@/components/sessions/panes/SessionPaneLazyLoader';

import type { ScmWalkthroughViewProps } from './ScmWalkthroughView';

const loadWalkthrough = () => import('./ScmWalkthroughView').then(module => module.ScmWalkthroughView);

/** The comparison can keep presenting Files while the optional reader remains unloaded. */
export function ScmWalkthroughEntry(props: ScmWalkthroughViewProps) {
    return <SessionPaneLazyLoader testID="scm-walkthrough" load={loadWalkthrough} props={props}
        renderFallback={fallback => <>{props.renderBar(null)}{fallback}</>} />;
}
