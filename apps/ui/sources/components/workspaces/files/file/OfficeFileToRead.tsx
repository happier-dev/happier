import * as React from 'react';

import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Agents change a file through its Project on a computer. This one has none, so the page shows it to read and says why. */
export function OfficeFileToReadLine({ onServer }: Readonly<{ onServer: boolean }>) {
    return <SurfaceFreshnessLine testID="office-file-to-read" glyph="eye"
        reason={t(onServer ? 'files.pane.page.toReadOnServer' : 'files.pane.page.toReadNoProject')} />;
}

/** The person's Projects couldn't be read, so nobody knows yet where this file belongs. */
export function OfficeFileLookupFailedState({ fileName }: Readonly<{ fileName: string }>) {
    return (
        <SurfaceStateCard
            testID="office-file-lookup-failed"
            kind="error"
            title={t('surfaceState.couldNotOpen', { name: fileName })}
            reason={t('files.pane.page.projectsNotRead')}
            action={{
                label: t('surfaceState.tryAgain'),
                testID: 'office-file-lookup-retry',
                onPress: () => { fireAndForget(sync.refreshProjectAccountRows(), { tag: 'OfficeFile.projects.retry' }); },
            }}
        />
    );
}
