import * as React from 'react';

import type { NewSessionRouteDto } from '@/components/appShell/workspace/promptLinkParams';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getTempData, peekTempData, type NewSessionData } from '@/utils/sessions/tempDataStore';

// These fields carry placement and its Home/Account context. The local
// suggestion travels with that placement so declining a move also drops its text.
type TargetEntryParams = NewSessionRouteDto & Readonly<{
    suggestedPrompt?: string;
    suggestedDirectory?: string;
}>;
const placementRouteKeys = ['machineId', 'machinePoolId', 'spawnServerId', 'directory', 'directoryKind', 'path'] as const;
const targetRouteKeys = [
    ...placementRouteKeys, 'machinePoolOverfull', 'draftServerId', 'draftAccountId', 'worktree', 'dataId',
    'suggestedPrompt', 'suggestedDirectory',
] as const satisfies readonly (keyof TargetEntryParams)[];
type TargetRouteParams = Pick<TargetEntryParams, typeof targetRouteKeys[number]>;

function readTempEntry(dataId: string | undefined) {
    const data = dataId ? peekTempData<NewSessionData>(dataId) : null;
    if (!data?.recordAssociation) return { data };
    const { recordAssociation, ...authoringData } = data;
    return { data: Object.keys(authoringData).length > 0 ? authoringData : null, recordAssociation };
}

function readTargetRequest(params: TargetEntryParams, entry: ReturnType<typeof readTempEntry>,
    retainedRecordAssociation?: NewSessionData['recordAssociation']) {
    const { data } = entry;
    const request = Object.fromEntries(targetRouteKeys.map(key => [key, params[key]])) as TargetRouteParams;
    const hasTempTarget = data?.executionTarget !== undefined || data?.managedMachineSelection !== undefined
        || data?.machineId !== undefined;
    return { params: request, entry, hasTempTarget,
        recordAssociation: entry.recordAssociation ?? retainedRecordAssociation,
        targetKey: JSON.stringify({ machineId: request.machineId, machinePoolId: request.machinePoolId,
            spawnServerId: request.spawnServerId, draftServerId: request.draftServerId, draftAccountId: request.draftAccountId }),
        requestKey: JSON.stringify(request) };
}

/** Hold a picker-return request before any Home, draft or placement consumer sees it. */
export function useNewSessionTargetRequest(
    params: TargetEntryParams,
    releaseFailedCreationThen: React.RefObject<(apply: () => void) => Promise<void>>,
    setParams: (params: TargetRouteParams) => void,
    onPlacementChosen: () => void,
): Readonly<{
    params: TargetEntryParams;
    tempSessionData: NewSessionData | null;
    recordAssociation?: NewSessionData['recordAssociation'];
}> {
    const entry = React.useMemo(() => readTempEntry(params.dataId), [params.dataId]);
    const [accepted, setAccepted] = React.useState(() => readTargetRequest(params, entry));
    const request = readTargetRequest(params, params.dataId === accepted.params.dataId ? accepted.entry : entry,
        accepted.recordAssociation);
    const { requestKey, targetKey } = request;
    const pending = targetKey !== accepted.targetKey
        || request.hasTempTarget && request.params.dataId !== accepted.params.dataId;
    const returnToAccepted = useEventCallback(() => setParams(accepted.params));

    const releaseRequest = useEventCallback((current: () => boolean) => {
        const accept = () => {
            if (placementRouteKeys.some(key => request.params[key]?.trim() && request.params[key] !== accepted.params[key])) {
                onPlacementChosen();
            }
            setAccepted(request);
        };
        if (!pending) {
            accept();
            return;
        }
        let applied = false;
        void releaseFailedCreationThen.current(() => {
            if (!current()) return;
            applied = true;
            accept();
        }).then(() => {
            // Return the navigation carrier too, so selecting the same Machine
            // again after declining is a fresh request rather than an unchanged param.
            if (current() && !applied) returnToAccepted();
        });
    });
    React.useEffect(() => {
        if (accepted.params.dataId) getTempData(accepted.params.dataId);
    }, [accepted.params.dataId]);
    React.useEffect(() => {
        if (accepted.requestKey === requestKey) return;
        let current = true;
        releaseRequest(() => current);
        return () => { current = false; };
    }, [accepted.requestKey, releaseRequest, requestKey]);

    const applied = pending ? accepted : request;
    const appliedParams = pending ? { ...params, ...accepted.params } : params;
    // The association alone does not hydrate or reset the composer's authored fields.
    return {
        params: applied.entry.recordAssociation && !applied.entry.data
            ? { ...appliedParams, dataId: undefined } : appliedParams,
        tempSessionData: applied.entry.data,
        recordAssociation: applied.recordAssociation,
    };
}
