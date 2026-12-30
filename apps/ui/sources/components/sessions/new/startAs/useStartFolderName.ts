import * as React from 'react';

import { useSessionWorkspaceDisplayPresentation } from '@/sync/domains/session/listing/useSessionWorkspaceDisplayPresentation';
import { t } from '@/text';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';

import type { StartAsFact, StartAsFolder } from './startAsPickerTypes';

/** A start's folder by the name its Session shows in the header: the Project's, else the folder's own. Its path stays one hover or hold away. */
export function useStartFolderName(serverId: string | null | undefined, folder: StartAsFolder | null): Pick<StartAsFact, 'value' | 'full'> {
    const { displayTitle } = useSessionWorkspaceDisplayPresentation({ serverId, metadata: folder });
    return React.useMemo(() => folder
        ? { value: displayTitle, full: formatSessionPath(folder.path, folder.homeDir) }
        : { value: t('newSession.folder.noFolder') }, [displayTitle, folder]);
}
