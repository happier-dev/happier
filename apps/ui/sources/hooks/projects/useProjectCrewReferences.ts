import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CrewArtifactHeaderV1Schema } from '@happier-dev/protocol/sessions';

import type { CrewSummary } from '@/components/settings/crews/crewEditorActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createScopedSnapshotLoader } from '@/sync/engine/scope/scopedSnapshotLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type CrewReference =
    | Readonly<{ kind: 'ready'; title: string; description?: string; icon?: CrewSummary['icon']; marks: CrewSummary['marks'];
        /** The owner's name when someone else shared this Crew. */
        sharedBy?: string }>
    | Readonly<{ kind: 'notShared' }>
    | Readonly<{ kind: 'unavailable'; code: string }>;

const EMPTY: ReadonlyMap<string, CrewReference> = new Map();

function unavailable(error: unknown): CrewReference {
    const code = readActionErrorCodeV1(error) ?? 'artifact_access_unavailable';
    return code === 'artifact_access_forbidden' ? { kind: 'notShared' } : { kind: 'unavailable', code };
}

/** One exact-Home batch opens only the headers for the references the page displays. */
export function useProjectCrewReferences(scope: ServerAccountScope | null, ids: readonly string[]) {
    const idsKey = JSON.stringify([...new Set(ids)].sort());
    const orderedIds = React.useMemo<readonly string[]>(() => JSON.parse(idsKey), [idsKey]);
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const key = JSON.stringify([serverId, accountId, idsKey]);
    const [snapshot, setSnapshot] = React.useState<{ key: string; values: ReadonlyMap<string, CrewReference> } | null>(null);
    const lifecycle = React.useMemo(() => {
        // Keyed by the scope's ids, not its object: callers may build an equal scope on every render.
        if (serverId === undefined || accountId === undefined || !orderedIds.length) return null;
        const scope = { serverId, accountId };
        const target = { key, serverId };
        const loader = createScopedSnapshotLoader({
            load: async (_target, { signal, isCurrent }) => {
                try {
                    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                    try {
                        const rows = await account.readArtifactHeaders(orderedIds, { signal });
                        if (!isCurrent()) return;
                        const values = new Map<string, CrewReference>();
                        orderedIds.forEach((id, index) => {
                            const row = rows[index];
                            if (!row) values.set(id, { kind: 'unavailable', code: 'artifact_access_unavailable' });
                            else if (row.status === 'rejected') values.set(id, unavailable(row.reason));
                            else if (!row.value) values.set(id, { kind: 'notShared' });
                            else {
                                const header = CrewArtifactHeaderV1Schema.safeParse(row.value.rawHeader);
                                values.set(id, header.success && row.value.isDecrypted
                                    ? { kind: 'ready', title: header.data.title, description: header.data.description,
                                        icon: header.data.icon, marks: header.data.marks,
                                        sharedBy: row.value.access === 'owner' ? undefined : row.value.ownerDisplayName ?? undefined }
                                    : { kind: 'unavailable', code: 'artifact_content_unavailable' });
                            }
                        });
                        setSnapshot({ key, values });
                    } finally { account.dispose(); }
                } catch (error) {
                    if (isCurrent()) setSnapshot({ key, values: new Map(orderedIds.map(id => [id, unavailable(error)])) });
                }
            },
            shouldLoadOnObserve: () => true,
            invalidateServer: () => {},
            invalidateTarget: () => {},
            matchesWake: event => !event.changeKinds || (event.changeKinds.includes('artifact')
                && (!event.entityIds || event.entityIds.some(id => orderedIds.includes(id)))),
            prepareWake: () => true,
        });
        return { loader, target };
    }, [key, serverId, accountId, orderedIds]);
    React.useEffect(() => lifecycle?.loader.observe(lifecycle.target), [lifecycle]);
    return snapshot?.key === key ? snapshot.values : EMPTY;
}
