import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** Scripts and dev servers run on a Machine; a folder reached on a server has its terminal instead. */
export function ServerFolderUnavailableState(props: Readonly<{
    size?: 'line';
    /** The checkout has no known address, so nothing says it lives on a server. */
    addressUnknown?: boolean;
}>): React.ReactElement {
    if (props.addressUnknown) return <SurfaceStateCard testID="project-checkout-unavailable" kind="unavailable" size={props.size}
        title={t('common.unavailable')} />;
    return <SurfaceStateCard testID="project-server-folder-unavailable" kind="unavailable" size={props.size}
        title={t('projects.widgets.serverFolderUnavailable')} />;
}
