import type { DeploymentAcceptedExecutionV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol';
import { getDeploymentTargetLinkCustodyLineageV1, getDeploymentTargetLinkLineageV1 } from '@happier-dev/deployments/contracts/v1';
import type { Tx } from '@/storage/inTx';
import { readDeploymentTargetsInTx } from './deploymentTargetLinkService';

type Link = NonNullable<Awaited<ReturnType<Tx['deploymentTargetLink']['findUnique']>>> & {
    machines: Awaited<ReturnType<Tx['deploymentTargetLinkMachine']['findMany']>>;
};

/** Settlement and disposition follow the daemon's receipt history. Plugin account
 * targets execute on their captured controller when no scalar target is placed. */
export async function readDeploymentTeardownSubjectsInTx(tx: Tx, link: Link,
    accepted: DeploymentAcceptedExecutionV1 | null, runtimeTargetLinkId: string | null,
    knownLinks?: readonly DeploymentTargetLinkHeaderV1[],
    lineage: 'receiptHistory' | 'continuousCustody' = 'receiptHistory',
) {
    const subjects = link.machines.length ? link.machines.map(member => ({ machineId: member.machineId, installationId: member.installationId }))
        : link.machineId && link.installationId ? [{ machineId: link.machineId, installationId: link.installationId }]
            : link.sourceKind === 'plugin' && accepted ? [accepted.controller] : [];
    if (link.sourceKind !== 'host' || link.targetKind !== 'ownServer' || !runtimeTargetLinkId || runtimeTargetLinkId === link.id) return subjects;
    const links = knownLinks ?? await readDeploymentTargetsInTx(tx, link.environmentId);
    const successor = links.find(value => value.id === runtimeTargetLinkId && value.deletedAtMs === undefined && value.detachedAtMs === undefined);
    const readLineage = lineage === 'continuousCustody' ? getDeploymentTargetLinkCustodyLineageV1 : getDeploymentTargetLinkLineageV1;
    if (!successor || successor.source.kind !== 'host' || successor.targetKind !== 'ownServer'
        || successor.source.id !== link.hostTargetId || !readLineage(successor, links).has(link.id)) return subjects;
    // The own-server successor covers the same Environment workload on the same installation.
    // A plugin resource keeps its own custody even when it shares that Machine.
    return subjects.filter(member => !successor.members.some(current => current.machineId === member.machineId
        && current.installationId === member.installationId));
}
