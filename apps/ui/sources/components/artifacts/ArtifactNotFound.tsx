import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** Not found and not shared read alike (the refusal never tells them apart); neither claims a history. */
export function ArtifactNotFound(props: Readonly<{
    testID: string;
    /** Its own page leads back to the list; in the browser's pane the list already stands beside it. */
    ownPage: boolean;
    /** Says what was opened where that is known. */
    title?: string;
    action?: SurfaceStateAction;
}>): React.ReactElement {
    const router = useRouter();
    return <SurfaceStateCard
        testID={props.testID}
        kind="empty"
        title={props.title ?? t('artifacts.notFound')}
        reason={t('artifacts.notFoundReason')}
        action={props.action ?? (props.ownPage
            ? { label: t('artifacts.backToArtifacts'), onPress: () => router.push('/artifacts' as never) }
            : undefined)}
    />;
}
