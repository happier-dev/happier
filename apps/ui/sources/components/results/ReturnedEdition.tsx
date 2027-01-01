import * as React from 'react';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';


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
    owningTask?: TaskResourceAddressV1;
}>) {
    const router = useRouter();
    const { serverId, artifactId, bodyVersion } = props;
    const key = JSON.stringify([serverId, artifactId, bodyVersion]);
    const [withheldKey, setWithheldKey] = React.useState<string | null>(null);
    // The Home gives them none of it. Another try changes nothing, so the row says that instead of leading there.
    const withheld = withheldKey === key;
    const entry = React.useMemo(() => withheld ? null : { serverId, artifactId, bodyVersion }, [artifactId, bodyVersion, serverId, withheld]);
    return <ResultSheet spaced>
        <ResultRow testID={props.testID} icon={withheld ? 'lock' : 'file-text'} entry={entry} onWithheld={() => setWithheldKey(key)} title={props.title?.trim() || t('artifacts.untitled')}
            version={withheld ? undefined : props.bodyVersion} fact={withheld ? t('sessionWork.cameBack.copyWithheld') : props.posted ? undefined : t('sessionWork.cameBack.toTask.reported')}
            open={withheld ? undefined : { label: t('sessionWork.cameBack.open.document'), onPress: () => {
                props.onOpen?.();
                router.push(artifactViewRoute(props.artifactId, { serverId: props.serverId, bodyVersion: props.bodyVersion, owningTask: props.owningTask }) as never);
            } }} />
    </ResultSheet>;
}
