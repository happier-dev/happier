import type { AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

import type { ActionOperationProjection } from '../actionOperations/actionOperationSelectors';
import type { ServerAccountScope } from '../scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '../server/serverProfiles';
import type { AccountNoticeArtifact, ExpectedHealthOperation } from './usageNoticeArtifacts';

function readCurrentHealthOperation(operation: ActionOperationProjection, scope: ServerAccountScope) {
    const { snapshot } = operation;
    const ref = snapshot.domainRef;
    return snapshot.state === 'running' && !snapshot.observation && !operation.isUnavailableProjection
        && operation.observation === 'available' && snapshot.scope.accountId === scope.accountId
        && areServerProfileIdentifiersEquivalent(operation.serverId, scope.serverId)
        && ref && 'serverId' in ref && areServerProfileIdentifiersEquivalent(ref.serverId, scope.serverId)
        ? ref : null;
}

export function isExpectedHealthOperationCandidate(operation: ActionOperationProjection, scope: ServerAccountScope): boolean {
    const ref = readCurrentHealthOperation(operation, scope);
    return (ref?.kind === 'machineService' && ref.operation !== 'start')
        || (ref?.kind === 'deployment' && ref.expectedDown !== undefined)
        || (ref?.kind === 'machineReboot' && ref.basis?.dispatchStarted === true);
}

/** The Action's active interruption applies only to the exact Environment generation. */
export function readDeploymentServiceInterruption(operation: ActionOperationProjection, scope: ServerAccountScope,
    environmentId: string, targetLinkId: string, deploymentId: string) {
    const ref = readCurrentHealthOperation(operation, scope);
    const expected = ref?.kind === 'deployment' && ref.environmentId === environmentId && ref.deploymentId === deploymentId
        ? ref.expectedDown : undefined;
    return expected?.targetLinkId === targetLinkId ? expected : null;
}

/** Match admitted notice headers against the same readable Action facts for rows and counts. */
export function readExpectedHealthOperation(header: AccountNoticeArtifactHeaderV1, operations: readonly ActionOperationProjection[],
    scope: ServerAccountScope): ExpectedHealthOperation | undefined {
    if (header.source.kind !== 'host' || header.source.topic !== 'service_health'
        || header.healthPhase !== 'open' || header.resolved) return undefined;
    const subject = header.source.subject;
    const service = subject.kind === 'healthCheck' && subject.subject.kind === 'machineService' ? subject.subject
        : subject.kind === 'deployment' || subject.kind === 'adopted' ? subject : null;
    let selected: Readonly<{ kind: ExpectedHealthOperation['kind']; operation: ActionOperationProjection }> | undefined;
    for (const operation of operations) {
        const { snapshot } = operation;
        const ref = readCurrentHealthOperation(operation, scope);
        if (!ref) continue;
        let kind: ExpectedHealthOperation['kind'] | undefined;
        if (ref.kind === 'machineService' && ref.subject.kind === 'machineService' && ref.operation !== 'start'
            && ref.subject.machineId === snapshot.scope.machineId) {
            if (service?.machineId === ref.subject.machineId && service.serviceId === ref.subject.serviceId) kind = ref.operation;
        } else if (ref.kind === 'deployment') {
            const expected = ref.expectedDown;
            if (!expected) continue;
            if (service?.machineId === expected.machineId && expected.serviceIds.includes(service.serviceId)) kind = expected.operation;
            if (subject.kind === 'domain' && subject.condition === 'domain_probe_failed'
                && expected.domains.some(domain => domain.environmentId === subject.environmentId
                    && domain.targetLinkId === subject.targetLinkId && domain.domainId === subject.domainId)) kind = expected.operation;
        } else if (ref.kind === 'machineReboot' && ref.basis?.dispatchStarted && ref.machineId === snapshot.scope.machineId) {
            if (service?.machineId === ref.machineId && ref.basis.expectedRunningServicesKnown
                && ref.basis.expectedRunningServiceIds.includes(service.serviceId)) kind = 'reboot';
            if (subject.kind === 'domain' && subject.condition === 'domain_probe_failed'
                && ref.basis.domains?.some(domain => domain.environmentId === subject.environmentId
                    && domain.targetLinkId === subject.targetLinkId && domain.domainId === subject.domainId
                    && domain.machineId === ref.machineId && domain.installationId === ref.installationId)) kind = 'reboot';
        }
        if (kind && (!selected || snapshot.createdAt > selected.operation.snapshot.createdAt)) selected = { kind, operation };
    }
    if (!selected) return undefined;
    return { kind: selected.kind, operation: {
        serverId: selected.operation.serverId, machineId: selected.operation.snapshot.scope.machineId,
        operationId: selected.operation.snapshot.operationId,
    } };
}

export function projectExpectedHealthNotice(entry: AccountNoticeArtifact, operations: readonly ActionOperationProjection[],
    scope: ServerAccountScope | null): AccountNoticeArtifact {
    const { header } = entry;
    const expectedDuring = scope ? readExpectedHealthOperation(header, operations, scope) : undefined;
    return expectedDuring ? { ...entry, header: header.type === 'update' ? header : { ...header, type: 'update' },
        expectedDuring } : entry;
}
