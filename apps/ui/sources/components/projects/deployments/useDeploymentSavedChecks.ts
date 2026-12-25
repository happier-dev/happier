import * as React from 'react';
import { HEALTH_REMOVE_ACTION_REF, savedHealthRemovalResultSchema } from '@happier-dev/plugins-machine-services/health-results';
import type { WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor, readActionApprovalRequestCreatedError, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';
import { buildServiceCheckHref } from './deploymentNavigation';
import { observeDeploymentSavedChecks, observedSavedCheck, type DeploymentSavedCheckSnapshot } from './observeDeploymentSavedChecks';
import { projectServiceCheckDefinition, serviceCheckTitle } from './serviceCheckPresentation';

type SavedSource = WorkflowTriggerHealthSourceV1;
export type DeploymentSavedCheck = Readonly<{
    source: SavedSource;
    check: SavedSource['source']['checks'][number];
    title: string;
    targetLabel: string | null;
    healthStatus: NonNullable<ReturnType<typeof observedSavedCheck>>['status'] | null;
    observedAt: number | null;
    addressRemoved: boolean;
    href: string;
}>;

/** The person's checks or their results couldn't be read, which is not the same as having none. */
export function savedChecksUnread(snapshot: DeploymentSavedCheckSnapshot): boolean {
    return snapshot.definitions.status === 'failed' || snapshot.resultFailure !== undefined;
}

/** Settings reads saved definitions even before a runtime target has its first deploy. */
export function useDeploymentSavedChecks(
    lifetime: ServerAccountScopeLifetime | null, environmentId: string, demanded: boolean, environmentName?: string,
) {
    const { snapshot, retry } = useDeploymentSavedCheckSnapshot(lifetime, environmentId, demanded, true);
    const sources = snapshot?.definitions.sources;
    const result = snapshot?.result;
    const rows = React.useMemo<readonly DeploymentSavedCheck[]>(() => {
        const names = environmentName ? new Map([[environmentId, environmentName]]) : undefined;
        return sources?.flatMap(source => source.source.checks.map(check => {
            const definition = projectServiceCheckDefinition(source.source, check);
            const observed = observedSavedCheck(result, source, check.checkId);
            return { source, check, title: serviceCheckTitle(definition, names).title, targetLabel: definition.targetLabel,
                href: buildServiceCheckHref({ automationId: source.automationId, triggerId: source.triggerId, checkId: check.checkId }),
                healthStatus: observed?.status ?? null, observedAt: observed?.observedAt ?? null,
                addressRemoved: observed?.addressRemoved === true };
        })) ?? [];
    }, [sources, environmentId, environmentName, result]);
    return { status: snapshot?.definitions.status ?? 'loading', failure: snapshot?.definitions.failure,
        unread: snapshot !== undefined && savedChecksUnread(snapshot), rows, retry };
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
            setObserved({ lifetime, environmentId, snapshot });
        }, { definitions });
        read.current = observation;
        return () => { observation.dispose(); read.current = null; };
    }, [lifetime, environmentId, demanded, definitions]);
    const retry = React.useCallback(() => read.current?.retry(), []);
    const snapshot = demanded && observed?.lifetime === lifetime && observed?.environmentId === environmentId ? observed.snapshot : undefined;
    return { snapshot, retry };
}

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
        }, { ...operation, externalActionTarget: { kind: 'machine', machineId } }));
    } catch (error) {
        const approval = readActionApprovalRequestCreatedError(error);
        if (approval) return { status: 'approvalRequested' as const, ...approval };
        throw error;
    }
}
