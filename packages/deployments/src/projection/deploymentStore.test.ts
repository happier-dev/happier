import { hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { describe, expect, it, vi } from 'vitest';
import { createDeploymentReceiptArtifactHeaderV1 } from '../artifacts/deploymentArtifacts.js';
import type { DeploymentEnvironmentHealthFeedV1 } from '../controller/deploymentReadControllerTypes.js';
import { createDeploymentReceiptDetailV1 } from '../testing/v1.js';
import { projectDeploymentReceiptHistoryPageV1, readOpenedDeploymentHistoryReceiptFactsV1 } from './deploymentReceiptFacts.js';
import { createDeploymentProjectionV1 } from './deploymentStore.js';

describe('deployment projection', () => {
    it('retains a service identity when a sibling is inserted or reordered, while publishing its real health changes', () => {
        const projection = createDeploymentProjectionV1();
        const db = { serviceId: 'db', state: 'up' as const, observedAt: 100, reason: null };
        const web = { serviceId: 'web', state: 'up' as const, observedAt: 100, reason: null };
        const publish = (services: DeploymentEnvironmentHealthFeedV1['members'][number]['services']) => projection.publish({
            status: 'ready', failure: null, value: { environmentId: 'environment', status: 'ready', members: [
                { machineId: 'machine', installationId: 'installation', status: 'ready', services },
            ] } satisfies DeploymentEnvironmentHealthFeedV1,
        });
        const services = () => (projection.getSnapshot().value as DeploymentEnvironmentHealthFeedV1).members[0]!.services;
        publish([db]);
        const firstDb = services()[0];
        const publications = vi.fn();
        projection.subscribe(publications);
        publish([web, { ...db }]);
        expect(services()[1]).toBe(firstDb);
        const firstWeb = services()[0];
        publish([{ ...db }, { ...web }]);
        expect(services()[0]).toBe(firstDb);
        expect(services()[1]).toBe(firstWeb);
        publish([{ ...db, state: 'down', observedAt: 200, reason: 'not_ready' }, { ...web }]);
        expect(services()[0]).not.toBe(firstDb);
        expect(services()[0]).toMatchObject({ state: 'down', observedAt: 200 });
        expect(services()[1]).toBe(firstWeb);
        expect(publications).toHaveBeenCalledTimes(3);
    });

    it('can read the opened facts from a running History row after its progress changes', () => {
        const projection = createDeploymentProjectionV1();
        const fixture = createDeploymentReceiptDetailV1();
        const history = (revision: number, label: string) => {
            const deployment = { ...fixture.deployment, state: 'running' as const, revision, contentBodyVersion: revision };
            if (!hasDeploymentReceiptContentV1(deployment)) throw new Error('Expected the fixture receipt Artifact');
            const content = { ...fixture.content, steps: [{ id: 'build', label, state: 'running' as const }] };
            return projectDeploymentReceiptHistoryPageV1({ items: [deployment], nextCursor: null }, [{
                artifactId: deployment.contentArtifactId,
                revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: revision },
                header: createDeploymentReceiptArtifactHeaderV1('Deployment', content),
                body: JSON.stringify(content),
            }]);
        };
        const publish = (value: ReturnType<typeof history>) => projection.publish({ status: 'ready', failure: null, value });
        const opened = () => readOpenedDeploymentHistoryReceiptFactsV1(
            (projection.getSnapshot().value as ReturnType<typeof history>).items[0]);
        publish(history(1, 'Prepare'));
        expect(opened()?.steps[0]?.label).toBe('Prepare');

        publish(history(2, 'Build'));
        expect(opened()?.steps[0]?.label).toBe('Build');
        publish(history(1, 'Prepare'));
        expect(opened()?.steps[0]?.label).toBe('Build');
    });
});
