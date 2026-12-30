import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/** Beside a finished SSH set-up: what did not happen to its saved host, and where to put it right. */
export function SavedSshHostNotice(props: Readonly<{ testID: string; notice: string | null | undefined }>) {
    return !props.notice ? null
        : <SurfaceStateCard testID={props.testID} kind="warning" size="line" accessibilitySemantics="status" title={props.notice} />;
}
