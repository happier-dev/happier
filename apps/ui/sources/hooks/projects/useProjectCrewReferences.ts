import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { LAUNCH_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { CrewArtifactHeaderV1Schema } from '@happier-dev/protocol/sessions';

import { presentLockedArtifact, type LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { readArtifactTeamIds } from '@/components/artifacts/owner/groupArtifactsByOwner';
import type { CrewSummary } from '@/components/settings/crews/crewEditorActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createScopedSnapshotLoader } from '@/sync/engine/scope/scopedSnapshotLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type CrewReference =
    | Readonly<{ kind: 'ready'; title: string; description?: string; icon?: CrewSummary['icon']; marks: CrewSummary['marks']; startable: boolean;
        /** The owner's name when someone else shared this Crew. */
        sharedBy?: string;
        /** The Teams whose members can all open it: the one that owns it, and those it is shared with. */
        teamIds: readonly string[] }>
    | Readonly<{ kind: 'notShared' }>
    | (Readonly<{ kind: 'locked' }> & LockedArtifactPresentation)
    | Readonly<{ kind: 'unavailable'; code: string }>;

export type CrewReferences = ReadonlyMap<string, CrewReference>;

const EMPTY: CrewReferences = new Map();
const NO_IDS: readonly string[] = [];
const ANY_LOCKED_PRESET: readonly string[] = [LAUNCH_PROFILE_ARTIFACT_KIND_V1];
type AccountContext = Awaited<ReturnType<typeof captureLazyActionAccountContext>>;

function unavailable(error: unknown): CrewReference {
    const code = readActionErrorCodeV1(error) ?? 'artifact_access_unavailable';
    return code === 'artifact_access_forbidden' ? { kind: 'notShared' } : { kind: 'unavailable', code };
}

async function readFirstLockedPreset(account: AccountContext, signal: AbortSignal): ReturnType<AccountContext['readArtifactHeaders']> {
    const { items } = await account.workflowArtifacts.list({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, limit: 500, signal });
    const locked = items.find(item => 'availability' in item);
    return locked ? await account.readArtifactHeaders([locked.artifactId], { signal }) : [];
}

/** One exact-Home batch opens only the headers for the references the page displays. */
export function useProjectCrewReferences(scope: ServerAccountScope | null, ids: readonly string[]): CrewReferences {
    const idsKey = JSON.stringify([...new Set(ids)].sort());
    const orderedIds = React.useMemo<readonly string[]>(() => JSON.parse(idsKey), [idsKey]);
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const key = JSON.stringify([serverId, accountId, idsKey]);
    const [snapshot, setSnapshot] = React.useState<{ key: string; values: CrewReferences } | null>(null);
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
                        const rows = orderedIds[0] === ANY_LOCKED_PRESET[0] ? await readFirstLockedPreset(account, signal) : await account.readArtifactHeaders(orderedIds, { signal });
                        if (!isCurrent()) return;
                        const values = new Map<string, CrewReference>();
                        orderedIds.forEach((id, index) => {
                            const row = rows[index];
                            if (!row) values.set(id, { kind: 'unavailable', code: 'artifact_access_unavailable' });
                            else if (row.status === 'rejected') values.set(id, unavailable(row.reason));
                            else if (!row.value) values.set(id, { kind: 'notShared' });
                            else if (row.value.isDecrypted === false) values.set(id, { kind: 'locked', ...presentLockedArtifact(row.value) });
                            else {
                                const header = CrewArtifactHeaderV1Schema.safeParse(row.value.rawHeader);
                                values.set(id, header.success
                                    ? { kind: 'ready', title: header.data.title, description: header.data.description,
                                        icon: header.data.icon, marks: header.data.marks, startable: header.data.startable,
                                        sharedBy: row.value.access === 'owner' ? undefined : row.value.ownerDisplayName ?? undefined,
                                        teamIds: readArtifactTeamIds(row.value) }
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
                && (!event.entityIds || orderedIds[0] === ANY_LOCKED_PRESET[0] || event.entityIds.some(id => orderedIds.includes(id)))),
            prepareWake: () => true,
        });
        return { loader, target };
    }, [key, serverId, accountId, orderedIds]);
    React.useEffect(() => lifecycle?.loader.observe(lifecycle.target), [lifecycle]);
    return snapshot?.key === key ? snapshot.values : EMPTY;
}

/** Undefined until the Home has answered, so a page can wait instead of first calling the item missing. */
function readLockedReference(references: CrewReferences, scope: ServerAccountScope | null, id: string | null): LockedArtifactPresentation | null | undefined {
    if (scope === null || id === null) return null;
    const reference = references.get(id);
    return reference && (reference.kind === 'locked' ? reference : null);
}

/** A Role or Crew this Account couldn't open: the words for it while its key is on its way, else null. */
export function useLockedReference(scope: ServerAccountScope | null, artifactId: string | null): LockedArtifactPresentation | null | undefined {
    const references = useProjectCrewReferences(artifactId === null ? null : scope, artifactId === null ? NO_IDS : [artifactId]);
    return readLockedReference(references, scope, artifactId);
}

/**
 * The words for a Preset that is missing while a key is on its way, else null. A Preset is referred to by a name its own
 * encrypted content holds, so any Preset still locked for this Account may be the missing one.
 */
export function useLockedPresetReference(scope: ServerAccountScope | null, missing: boolean): LockedArtifactPresentation | null | undefined {
    const references = useProjectCrewReferences(missing ? scope : null, missing ? ANY_LOCKED_PRESET : NO_IDS);
    return readLockedReference(references, scope, missing ? LAUNCH_PROFILE_ARTIFACT_KIND_V1 : null);
}
