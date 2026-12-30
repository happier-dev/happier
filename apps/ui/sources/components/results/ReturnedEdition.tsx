import * as React from 'react';

import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { t } from '@/text';
import { ResultRow, ResultSheet } from './ReturnedResults';

/**
 * One version somebody returned to a Task, or posted into a Discussion. It opens exactly that version for whoever may read it, whoever the Task
 * belongs to by then. The fact of a returned one is where a review of this same version will speak once one can be read.
 */
export function ReturnedEdition(props: Readonly<{
    testID: string; serverId: string; artifactId: string; bodyVersion: number; title: string | null; onOpen?: () => void;
    /** Posted by itself: nobody reported it for a Task. */
    posted?: boolean;
}>) {
    const router = useRouter();
    const { serverId, artifactId, bodyVersion } = props;
    const entry = React.useMemo(() => ({ serverId, artifactId, bodyVersion }), [artifactId, bodyVersion, serverId]);
    return <ResultSheet spaced>
        <ResultRow testID={props.testID} icon="file-text" entry={entry} title={props.title?.trim() || t('artifacts.untitled')}
            version={props.bodyVersion} fact={props.posted ? undefined : t('sessionWork.cameBack.toTask.reported')}
            open={{ label: t('sessionWork.cameBack.open.document'), onPress: () => {
                props.onOpen?.();
                router.push(artifactViewRoute(props.artifactId, { serverId: props.serverId, bodyVersion: props.bodyVersion }) as never);
            } }} />
    </ResultSheet>;
}
