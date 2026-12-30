import * as React from 'react';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import { isPluginActionConfirmationDeclined, projectPluginActionControlExecutionV1 } from '@happier-dev/plugin-ui/hostApi';
import { usePluginHostApi, usePluginTranslation, usePluginUiEphemeralSharedScope, useSurfaceContext } from '@happier-dev/plugin-ui';
import { createTriageEntrySessionStartController, type TriageStartHostV1, type TriageEntrySessionStartOptionsV1, type TriageEntrySessionStartControllerV1, type TriageEntrySessionStartPhaseV1 } from '../../sessions/entrySessionStartController.js';
import {
    readTriageEntrySessionStartTargetV1,
    type TriageEntrySessionStartChoicesHostV1,
    type TriageEntrySessionStartTargetV1,
} from '../../sessions/entryStartChoices.js';
import type { TriageActionV1 } from '../../settings/actions.js';
export * from '../../sessions/entrySessionStartController.js';
export type { TriageEntrySessionStartTargetV1 } from '../../sessions/entryStartChoices.js';

export type TriageEntrySessionStartUiControllerV1 = Omit<TriageEntrySessionStartControllerV1, 'settleAction'> & Readonly<{ settleAction: PluginUiActionControlController['onSettled'] }>;

export function projectTriageEntrySessionSettlement(
    execution: Parameters<typeof projectPluginActionControlExecutionV1>[0],
    translate: Parameters<typeof projectPluginActionControlExecutionV1>[1],
): ReturnType<typeof projectPluginActionControlExecutionV1> {
    const settlement = projectPluginActionControlExecutionV1(execution, translate);
    return isPluginActionConfirmationDeclined(settlement) ? { status: 'idle' } : settlement;
}

function createReviewStartScope(controller: ReturnType<typeof createTriageEntrySessionStartController>, retire: () => void) {
    const value: { controller?: typeof controller; settlement?: TriageEntrySessionStartPhaseV1 } = { controller };
    return {
        value,
        retainWhenIdle: true as const,
        onIdle: () => {
            const owner = value.controller;
            if (owner === undefined) return;
            const retained = owner.dispose(settlement => {
                delete value.controller;
                value.settlement = settlement;
            });
            if (retained) return;
            // A returning PR can rebind as its detail loads. Keep the detached
            // outcome across those readers until another action changes the phase.
            if (value.settlement === owner.getSnapshot().phase) {
                delete value.controller;
            } else {
                retire();
            }
        },
        dispose: () => { value.controller?.dispose(); },
    };
}

export function useTriageEntrySessionStart(
    options?: TriageEntrySessionStartOptionsV1 & Readonly<{ reviewKey?: string; taskKey?: string }>,
): TriageEntrySessionStartUiControllerV1 {
    const host = usePluginHostApi() as unknown as TriageStartHostV1;
    const text = usePluginTranslation();
    const scope = usePluginUiEphemeralSharedScope();
    const reviewKey = options?.reviewKey;
    const taskKey = options?.taskKey;
    const local = React.useMemo(() => createTriageEntrySessionStartController(host, options), [host, options?.mintCreationKey, scope, reviewKey, taskKey]);
    const [shared, setShared] = React.useState<Readonly<{ local: typeof local; owner: typeof local }> | null>(null);
    React.useLayoutEffect(() => {
        // A Task owns its start across a replacement of the detail's execution origin.
        // Keep the controller that asked for placement and owns any dispatch recovery.
        const taskLease = taskKey === undefined ? null : scope?.acquireAccountBound?.(`triage.task-entry-start.v1:${taskKey}`, () => ({
            value: local,
            retainWhenIdle: true,
            onIdle: () => {
                if (local.getSnapshot().phase.kind === 'idle' && local.getRecovery() === null) taskLease?.retire?.();
            },
            dispose: () => { local.dispose(); },
        }));
        if (taskLease != null) {
            const owner = taskLease.value;
            owner.activate(host);
            setShared({ local, owner });
            return taskLease.release;
        }
        const lease = scope === null || reviewKey === undefined ? null : scope.acquire(`triage.review-entry-start.v1:${reviewKey}`, () => ({
            ...createReviewStartScope(local, () => lease?.retire?.()),
        }));
        if (lease === null) {
            local.activate(host);
            return () => local.dispose();
        }
        const existing = lease.value.controller;
        const owner = existing ?? local;
        owner.activate(host, existing === undefined ? lease.value.settlement : undefined);
        lease.value.controller = owner;
        setShared({ local, owner });
        return lease.release;
    }, [scope, reviewKey, taskKey, local, host]);
    const owner = shared?.local === local ? shared.owner : local;
    const snapshot = React.useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
    const settleAction = React.useCallback<PluginUiActionControlController['onSettled']>(execution => {
        owner.getSnapshot().settleAction(projectTriageEntrySessionSettlement(execution, text));
    }, [owner, text]);
    return React.useMemo(() => ({ ...snapshot, settleAction }), [snapshot, settleAction]);
}

export function useTriageEntrySessionStartChoices(
    input: Readonly<{ action: Pick<TriageActionV1, 'profileId'> | null; bindTarget?: boolean }>,
): Readonly<{ defaultTarget: TriageEntrySessionStartTargetV1; settlingAgentLabel?: string }> {
    const host = usePluginHostApi() as unknown as TriageEntrySessionStartChoicesHostV1;
    const scope = usePluginUiEphemeralSharedScope();
    const profileId = input.action?.profileId;
    const preferredAgent = useSurfaceContext().preferredAgent;
    const preferredAgentLabel = preferredAgent?.label;
    const preferredAgentTargetKey = profileId === null ? preferredAgent?.targetKey : undefined;
    const hasAccountPreferredAgent = input.bindTarget !== true && profileId === null && preferredAgentLabel !== undefined;
    const [settled, setSettled] = React.useState<Readonly<{
        host: typeof host; scope: typeof scope; preferredAgentTargetKey?: string; profileId: TriageActionV1['profileId']; target: TriageEntrySessionStartTargetV1;
        profileLabel?: string;
    }> | null>(null);
    const current = settled?.host === host && settled.scope === scope && settled.preferredAgentTargetKey === preferredAgentTargetKey && settled.profileId === profileId ? settled : null;
    const defaultTarget: TriageEntrySessionStartTargetV1 = hasAccountPreferredAgent ? { status: 'idle' }
        : current?.target ?? { status: 'idle' };
    React.useLayoutEffect(() => {
        if (profileId === undefined || hasAccountPreferredAgent) return;
        const lifetime = new AbortController();
        const profileLabels = profileId === null ? null : scope?.acquire('triage.entry-profile-labels.v1', () => {
            const labels = new Map<string, string>();
            return { value: labels, retainWhenIdle: true, dispose: () => labels.clear() };
        });
        const profileLabel = profileId === null ? undefined : profileLabels?.value.get(profileId);
        setSettled({ host, scope, profileId, preferredAgentTargetKey, target: { status: 'loading' },
            ...(profileLabel === undefined ? {} : { profileLabel }) });
        void readTriageEntrySessionStartTargetV1(host, profileId, { signal: lifetime.signal, preferredAgentTargetKey }).then((result) => {
            if (lifetime.signal.aborted) return;
            if (profileId !== null && result.status === 'ready' && result.agent !== null) {
                profileLabels?.value.set(profileId, result.agent.label);
            }
            setSettled({ host, scope, profileId, preferredAgentTargetKey, target: result });
        });
        return () => { lifetime.abort(); profileLabels?.release(); };
    }, [host, scope, profileId, hasAccountPreferredAgent, preferredAgentTargetKey]);
    // The host's Account choice already names the default. Placement is resolved when someone actually presses.
    const settlingAgentLabel = defaultTarget.status === 'loading' || defaultTarget.status === 'idle'
        ? profileId === null ? preferredAgentLabel : current?.profileLabel
        : undefined;
    return { defaultTarget, ...(settlingAgentLabel === undefined ? {} : { settlingAgentLabel }) };
}
