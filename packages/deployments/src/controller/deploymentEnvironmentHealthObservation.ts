import { selectDeploymentRuntimeTargetLinkV1 } from '../projection/deploymentSelectors.js';
import type { createDeploymentProjectionV1 } from '../projection/deploymentStore.js';
import type { DeploymentDomainReadPageV1, DeploymentEnvironmentReadDetailV1, DeploymentReadScopeV1, DeploymentReadTransportV1 } from './deploymentReadControllerTypes.js';

export type DeploymentEnvironmentHealthObservationV1 = {
    basis: string;
    abort: AbortController;
    stop?: () => void;
};
type Entry = {
    projection: ReturnType<typeof createDeploymentProjectionV1>;
    healthObservation: DeploymentEnvironmentHealthObservationV1 | undefined;
};

/** Metadata and receipt progress preserve health; protection changes its aggregate semantics. */
export function deploymentEnvironmentHealthBasisV1(detail: DeploymentEnvironmentReadDetailV1): string {
    const link = selectDeploymentRuntimeTargetLinkV1(detail);
    return JSON.stringify([link?.id ?? null, detail.environment.protection,
        detail.environment.ingress?.kind === 'edgeCaddy' ? [link?.revision, detail.environment.controllerMachineId,
            detail.environment.ingress.edgeMachineId] : null,
        link?.members.filter(member => member.state === 'active')
        .map(member => JSON.stringify([member.machineId, member.installationId])).sort() ?? [],
        // A platform has no members: the version it serves is what its health was read for.
        link && link.targetKind !== 'ownServer' ? link.activeDeploymentId : null]);
}

export function retainDeploymentEnvironmentHealthV1(detail: DeploymentEnvironmentReadDetailV1,
    previous: DeploymentEnvironmentReadDetailV1 | null | undefined): DeploymentEnvironmentReadDetailV1 {
    return previous?.healthFeed && deploymentEnvironmentHealthBasisV1(previous) === deploymentEnvironmentHealthBasisV1(detail)
        ? { ...detail, healthFeed: previous.healthFeed, healthAggregate: previous.healthAggregate } : detail;
}

export function stopDeploymentEnvironmentHealthObservationV1(entry: Entry): void {
    const observation = entry.healthObservation;
    entry.healthObservation = undefined;
    releaseObservation(observation);
}

function releaseObservation(observation: DeploymentEnvironmentHealthObservationV1 | undefined): void {
    observation?.abort.abort();
    observation?.stop?.();
}

function replaceObservation(entry: Entry, basis: string, subscribe: (signal: AbortSignal) => () => void): void {
    const previous = entry.healthObservation;
    const current: DeploymentEnvironmentHealthObservationV1 = { basis, abort: new AbortController() };
    entry.healthObservation = current;
    try {
        // The new projection may borrow the same Resource. Acquire it before releasing the last old borrower.
        const stop = subscribe(current.abort.signal);
        if (current.abort.signal.aborted) stop();
        else current.stop = stop;
    } catch (error) {
        if (entry.healthObservation === current) stopDeploymentEnvironmentHealthObservationV1(entry);
        throw error;
    } finally {
        releaseObservation(previous);
    }
}

/** The controller's existing projection and demand entries own this subscription. */
export function reconcileDeploymentEnvironmentHealthObservationV1(entry: Entry, detail: DeploymentEnvironmentReadDetailV1 | null,
    scope: DeploymentReadScopeV1, transport: DeploymentReadTransportV1,
    onHealth: Parameters<NonNullable<DeploymentReadTransportV1['observeEnvironmentHealth']>>[2]): void {
    const observe = transport.observeEnvironmentHealth;
    if (!detail || !observe) {
        stopDeploymentEnvironmentHealthObservationV1(entry);
        return;
    }
    const basis = deploymentEnvironmentHealthBasisV1(detail);
    if (entry.healthObservation?.basis === basis) return;
    replaceObservation(entry, basis, signal => observe(scope, detail, (healthFeed, healthAggregate) => {
        if (entry.healthObservation?.abort.signal !== signal) return;
        onHealth(healthFeed, healthAggregate);
    }, { signal }));
}

/** The same controller demand owns Domain facts; Home metadata never waits for a Machine. */
export function reconcileDeploymentDomainHealthObservationV1(entry: Entry, enabled: boolean,
    scope: DeploymentReadScopeV1, environmentId: string, transport: DeploymentReadTransportV1,
    environmentDetail?: DeploymentEnvironmentReadDetailV1 | null): void {
    const page = entry.projection.getSnapshot().value as DeploymentDomainReadPageV1 | null;
    const observe = transport.observeDomainHealth;
    if (!enabled || !page?.items.length || !observe || environmentDetail === null) {
        stopDeploymentEnvironmentHealthObservationV1(entry);
        return;
    }
    const basis = JSON.stringify([
        environmentDetail?.environment.controllerMachineId, environmentDetail?.environment.runtimeTargetLinkId,
        environmentDetail?.runtimeTargetLink?.targetKind,
        page.items.map(({ domain }) => [domain.id, domain.revision, domain.targetLinkId]),
    ]);
    if (entry.healthObservation?.basis === basis) return;
    replaceObservation(entry, basis, signal => observe(scope, environmentId, page.items, items => {
        if (entry.healthObservation?.abort.signal !== signal) return;
        const snapshot = entry.projection.getSnapshot();
        if (snapshot.value) entry.projection.publish({ ...snapshot,
            value: { ...snapshot.value as DeploymentDomainReadPageV1, items } });
    }, { signal, ...(environmentDetail ? { environmentDetail } : {}) }));
}
