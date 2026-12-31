import type { DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

type ModelProjection = Extract<DaemonProviderModelProjectionResponseV1, { status: 'success' }>;
type Group = ModelProjection['groups'][number];
type Source = Readonly<{ connectionId?: string | null; target?: Group['connectedAccountTarget'] }>;

const sameSource = (left: Source, right: Source) => left.target || right.target
    ? sameStrictJsonValue(left.target, right.target) : left.connectionId === right.connectionId;
const groupSource = (group: Group): Source => ({ connectionId: group.connectionId, target: group.connectedAccountTarget });

/**
 * Rows once shown stay while their source is read again, and beside its reason when that read fails.
 * A partial answer speaks only for the sources it names. A settled answer speaks for all of them: a source it
 * neither lists nor reports as failed is gone. Returns `answer` itself when it already covers what is shown.
 */
export function retainShownModelProjection(
    shown: ModelProjection | null,
    answer: ModelProjection | null,
    settled: boolean,
): ModelProjection | null {
    if (!shown || !answer) return answer ?? shown;
    const answered: Source[] = [...answer.groups.map(groupSource),
        ...(answer.hiddenSources ?? []).map(({ connectionId }): Source => ({ connectionId }))];
    const failed: Source[] = (answer.refreshFailures ?? [])
        .map(({ connectionId, error }): Source => ({ connectionId, target: error.connectedAccountTarget }));
    const combined = answer.combinedProjection;
    const keeps = (source: Source) => !answered.some(row => sameSource(row, source)) && (!settled
        || failed.some(row => sameSource(row, source))
        || (source.target ? combined?.managedSources : combined?.savedConnections)?.status === 'error');
    const groups = shown.groups.filter(group => keeps(groupSource(group)));
    const hiddenSources = (shown.hiddenSources ?? []).filter(({ connectionId }) => keeps({ connectionId }));
    const refreshFailures = settled ? [] : (shown.refreshFailures ?? []).filter(({ connectionId, error }) => {
        const source: Source = { connectionId, target: error.connectedAccountTarget };
        return keeps(source) && !failed.some(row => sameSource(row, source));
    });
    if (!groups.length && !hiddenSources.length && !refreshFailures.length) return answer;
    const all = [...answer.groups, ...groups];
    const saved = all.filter(group => !group.connectedAccountTarget);
    const projection = combined ?? shown.combinedProjection;
    return {
        ...answer,
        groups: [...saved, ...all.filter(group => group.connectedAccountTarget)],
        hiddenSources: [...(answer.hiddenSources ?? []), ...hiddenSources],
        refreshFailures: [...(answer.refreshFailures ?? []), ...refreshFailures],
        ...(projection ? { combinedProjection: projection.savedConnections.status === 'success'
            ? { ...projection, savedConnections: { ...projection.savedConnections, groupCount: saved.length } } : projection } : {}),
    };
}
