import * as React from 'react';
import { HEALTH_REMOVE_ACTION_REF, savedHealthRemovalResultSchema } from '@happier-dev/plugins-machine-services/health-results';
import type { WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor, readActionApprovalRequestCreatedError, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';
import { buildServiceCheckHref } from './deploymentNavigation';
import { observeDeploymentSavedChecks, observedHomeCheck, observedSavedCheck, savedChecksUnread, type DeploymentSavedCheckSnapshot } from './observeDeploymentSavedChecks';
import { readOwnEnvironmentSavedHealth } from './readEnvironmentSavedHealth';
import { projectServiceCheckDefinition, serviceCheckTitle } from './serviceCheckPresentation';

type SavedSource = WorkflowTriggerHealthSourceV1;
export type DeploymentSavedCheck = Readonly<{
    /** `observer`: the computer that runs the check; none for one the Home runs. */
    source: Pick<SavedSource, 'automationId' | 'triggerId' | 'enabled' | 'observer'>;
    check: SavedSource['source']['checks'][number];
    title: string;
    targetLabel: string | null;
    healthStatus: NonNullable<ReturnType<typeof observedSavedCheck>>['status'] | null;
    observedAt: number | null;
    addressRemoved: boolean;
    href: string;
}>;

/** Settings reads saved definitions even before a runtime target has its first deploy. */
export function useDeploymentSavedChecks(
    lifetime: ServerAccountScopeLifetime | null, environmentId: string, demanded: boolean, environmentName?: string,
) {
    const { snapshot, retry } = useDeploymentSavedCheckSnapshot(lifetime, environmentId, demanded, true);
    const sources = snapshot?.definitions.sources;
    const homeChecks = snapshot?.definitions.homeChecks;
    const result = snapshot?.result;
    const [live, setLive] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; environmentId: string; sources: typeof sources;
        items: Awaited<ReturnType<typeof readOwnEnvironmentSavedHealth>>['items'];
    }> | null>(null);
    React.useEffect(() => {
        if (!demanded || !lifetime || !sources?.length) return;
        const controller = new AbortController();
        const signal = controller.signal;
        void readOwnEnvironmentSavedHealth(lifetime, environmentId, sources, signal).then(({ items }) => {
            if (!signal.aborted && lifetime.isCurrent()) setLive({ lifetime, environmentId, sources, items });
        }, () => {
            // The retained observation already shown in the row is the offline fallback.
            if (!signal.aborted) setLive(null);
        });
        return () => { controller.abort(); };
    }, [demanded, lifetime, environmentId, sources]);
    const liveItems = demanded && live?.lifetime === lifetime && live.environmentId === environmentId && live.sources === sources
        ? live.items : undefined;

    const rows = React.useMemo<readonly DeploymentSavedCheck[]>(() => {
        if (!lifetime) return [];
        const names = environmentName ? new Map([[environmentId, environmentName]]) : undefined;
        const row = (source: DeploymentSavedCheck['source'] & Pick<SavedSource, 'source'>, check: DeploymentSavedCheck['check'],
            observed: ReturnType<typeof observedSavedCheck>): DeploymentSavedCheck => {
            const definition = projectServiceCheckDefinition(source.source, check);
            return { source, check, title: serviceCheckTitle(definition, names).title, targetLabel: definition.targetLabel,
                href: buildServiceCheckHref({ serverId: lifetime.scope.serverId, automationId: source.automationId, triggerId: source.triggerId, checkId: check.checkId }),
                healthStatus: observed?.status ?? null, observedAt: observed?.observedAt ?? null,
                addressRemoved: observed?.addressRemoved === true };
        };
        const liveByTrigger = new Map<string, Map<string, number>>();
        for (const item of liveItems ?? []) {
            const observedAt = item.retained?.result.observedAt;
            if (observedAt === undefined) continue;
            const checks = liveByTrigger.get(item.triggerId) ?? new Map<string, number>();
            checks.set(item.checkId, observedAt);
            liveByTrigger.set(item.triggerId, checks);
        }
        return [
            ...(sources ?? []).flatMap(source => source.source.checks.map(check => {
                const saved = observedSavedCheck(result, source, check.checkId);
                const liveAt = liveByTrigger.get(source.triggerId)?.get(check.checkId);
                return row(source, check, saved && liveAt !== undefined && liveAt > saved.observedAt
                    ? { ...saved, observedAt: liveAt } : saved);
            })),
            ...(homeChecks ?? []).flatMap(home => home.source.checks.map(check => row({ ...home, observer: null }, check, observedHomeCheck(home, check.checkId)))),
        ];
    }, [lifetime, sources, homeChecks, environmentId, environmentName, result, liveItems]);
    // Each check source holds its own alert choice; a check's page is where that choice is changed.
    const alerts = React.useMemo(() => {
        const choosing = [...(sources ?? []), ...(homeChecks ?? [])].filter(({ source }) => source.alerts !== undefined);
        return choosing.length === 0 ? null : {
            channelCount: new Set(choosing.flatMap(({ source }) => (source.alerts?.channels ?? []).map(channel => JSON.stringify(channel)))).size,
            href: rows.find(({ source }) => choosing.some(({ triggerId }) => triggerId === source.triggerId))?.href,
        };
    }, [sources, homeChecks, rows]);
    return { status: snapshot?.definitions.status ?? 'loading', failure: snapshot?.definitions.failure,
        unread: snapshot !== undefined && savedChecksUnread(snapshot), rows, alerts, retry };
}

export function useDeploymentSavedCheckSnapshot(
    lifetime: ServerAccountScopeLifetime | null, environmentId: string, demanded: boolean, definitions: boolean,
) {
    const [observed, setObserved] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; environmentId: string; snapshot: DeploymentSavedCheckSnapshot;
    }> | null>(null);
    const read = React.useRef<ReturnType<typeof observeDeploymentSavedChecks> | null>(null);
    React.useEffect(() => {
        if (!lifetime || !demanded) return;
        const observation = observeDeploymentSavedChecks(lifetime, environmentId, snapshot => {
            setObserved(previous => {
                // A reveal can begin with an empty snapshot while the old bars still belong to this Environment.
                const priorHistory = previous?.lifetime === lifetime && previous.environmentId === environmentId
                    ? previous.snapshot.primaryHistory : undefined;
                const keepHistory = snapshot.pending && !snapshot.primaryHistory && !savedChecksUnread(snapshot) && priorHistory?.history;
                return { lifetime, environmentId, snapshot: keepHistory ? { ...snapshot, primaryHistory: priorHistory } : snapshot };
            });
        }, { definitions });
        read.current = observation;
        return () => { observation.dispose(); read.current = null; };
    }, [lifetime, environmentId, demanded, definitions]);
    const retry = React.useCallback(() => read.current?.retry(), []);
    const snapshot = demanded && observed?.lifetime === lifetime && observed?.environmentId === environmentId ? observed.snapshot : undefined;
    return { snapshot, retry };
}

/** The caller has asked the person already, naming the check. */
export async function removeCheckFromSharedHealthSource(lifetime: ServerAccountScopeLifetime,
    { automationId, triggerId, checkId, machineId }: Readonly<{ automationId: string; triggerId: string; checkId: string; machineId: string }>,
    operation?: UiActionOperation) {
    if (!lifetime.isCurrent()) throw new HappyError('action_account_scope_changed', false, { code: 'action_account_scope_changed' });
    const execute = createFrontDoorUiActionExecutor(undefined, {
        serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
    });
    try {
        return savedHealthRemovalResultSchema.parse(await execute('action.invoke', {
            action: HEALTH_REMOVE_ACTION_REF,
            input: { automationId, triggerId, checkId },
        }, { ...operation, confirmed: true, externalActionTarget: { kind: 'machine', machineId } }));
    } catch (error) {
        const approval = readActionApprovalRequestCreatedError(error);
        if (approval) return { status: 'approvalRequested' as const, ...approval };
        throw error;
    }
}
