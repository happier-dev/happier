import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** Scripts and dev servers run on a Machine; a folder reached on a server has its terminal instead. */
export function ServerFolderUnavailableState(props: Readonly<{ size?: 'line' }>): React.ReactElement {
    return <SurfaceStateCard testID="project-server-folder-unavailable" kind="unavailable" size={props.size}
        title={t('projects.widgets.serverFolderUnavailable')} />;
}
