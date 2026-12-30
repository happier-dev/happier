import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useReturnedResults } from '@/components/results/useReturnedResults';
import { ResultRow, ResultSheet } from '@/components/results/ReturnedResults';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** The day a snapshot says, on its print and wherever it is named. */
export const snapshotDay = (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/** Under a live page that is open by itself: the newest snapshot somebody posted of it. Nothing until there is one. */
export function PageSnapshotCard({ serverId, sessionId, itemId, revision }: Readonly<{
    serverId: string;
    sessionId: string;
    itemId: string;
    /** The page as it stands now. A snapshot names the one it was taken of. */
    revision: string | null;
}>) {
    const router = useRouter();
    const scope = React.useMemo(() => ({ kind: 'session' as const, serverId, sessionId }), [serverId, sessionId]);
    const { rows } = useReturnedResults(scope, { enabled: true, reuseCurrent: true, snapshots: true });
    // The newest comes first.
    const row = rows.find(({ returned }) => returned.by.kind === 'account' && returned.source?.itemId === itemId);
    const entry = React.useMemo(() => row ? { serverId: row.serverId, artifactId: row.key, bodyVersion: row.returnedVersion } : null, [row]);
    if (!row || !entry) return null;
    return <ResultSheet>
        <ResultRow testID="page-snapshot-card" icon="image" entry={entry} print
            title={t('sessionWork.allResults.snapshotOf', { day: snapshotDay(row.returned.at) })}
            fact={revision !== null && row.returned.source?.revision !== revision ? t('sessionWork.allResults.changedSince') : null}
            open={{ label: t('sessionWork.cameBack.open.page'), onPress: () => router.push(artifactViewRoute(row.key, { serverId: row.serverId, bodyVersion: row.returnedVersion }) as never) }} />
    </ResultSheet>;
}
