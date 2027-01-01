import * as React from 'react';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';

import { readAccountNoticeListHeader, type AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { useArtifact } from '@/sync/domains/state/storage';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useWayToHelpNotice } from './useWayToHelpNotice';
import { WayToHelpCard } from './WayToHelpCard';

/** The one private card from its stored notice: under its Inbox row, on its own page, on Home and on the Run that found it. */
export function WayToHelpNotice({ testID, entry, serverId, titled }: Readonly<{ testID: string; entry: AccountNoticeArtifact; serverId: string; titled?: boolean }>) {
    const card = useWayToHelpNotice(entry, useActiveServerAccountScope(serverId));
    return card ? <WayToHelpCard {...card} testID={testID} titled={titled} /> : null;
}

/** What a Run found, when that was a way to help. Every other result draws nothing here. */
export function WorkflowRunWayToHelp({ testID, result, serverId }: Readonly<{ testID: string; result: JsonValue | undefined; serverId: string | null }>) {
    const found = isJsonObject(result) && isJsonObject(result.workSuggestion) ? result.workSuggestion.artifactId : null;
    const artifact = useArtifact(typeof found === 'string' ? found : null);
    const scope = useActiveServerAccountScope(serverId ?? undefined);
    const entry = React.useMemo(() => {
        const header = artifact && readAccountNoticeListHeader(artifact, scope?.accountId);
        return artifact && header ? { artifact, header } : null;
    }, [artifact, scope?.accountId]);
    return entry && serverId !== null ? <WayToHelpNotice key={entry.artifact.id} testID={testID} entry={entry} serverId={serverId} /> : null;
}
