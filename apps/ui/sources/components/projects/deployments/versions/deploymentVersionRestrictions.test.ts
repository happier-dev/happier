import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { describe, expect, it, vi } from 'vitest';

import { projectClosedDeploymentEnvironments } from './useDeploymentVersions';
import { settleDeploymentVersionActionResult } from './deploymentVersionActionResult';

describe('flag restrictions in the App', () => {
    it('lists closed Environments once without any flag record and preserves the Home running-test refusal', async () => {
        const failure = { ok: false as const, error: 'deployment_conflict', errorCode: 'deployment_conflict',
            details: { reason: 'deployment_version_test_running' } };
        const refresh = vi.fn(async () => {});
        expect.soft(await settleDeploymentVersionActionResult(failure, refresh)).toEqual({
            status: 'refused', reason: 'testRunning', code: 'deployment_conflict', failure,
        });
        const uncounted = { ...failure, details: { reason: 'deployment_version_step_check_unavailable' } };
        expect.soft(await settleDeploymentVersionActionResult(uncounted, refresh)).toEqual({
            status: 'refused', reason: 'stepCheckAway', code: 'deployment_conflict', failure: uncounted,
        });
        expect.soft(refresh).not.toHaveBeenCalled();

        const askable = [{ key: 'landing', asked: true as const }, { key: 'secondary' }];
        const closed = { environmentId: 'production', environmentName: 'Production', production: true, askNames: ['Release owner'], askable };
        const unreachable = async () => { throw new Error('Expected only the version LIST'); };
        const controller = createDeploymentReadControllerV1({
            scope: { serverId: 'home', accountId: 'reader', projectSourceId: 'project' },
            transport: { listEnvironments: unreachable, readEnvironment: unreachable, listHistory: unreachable, readReceipt: unreachable,
                listVersionRows: async () => ({ ok: true, value: { items: [], closedEnvironmentIds: ['production'],
                    askableVersionsByEnvironment: { production: askable } } }),
            },
        });
        const lease = controller.acquireChanges({ mounted: true, visible: true, focused: true });
        try {
            await lease.refresh();
            const page = lease.getSnapshot().value;
            expect(page).toMatchObject({ items: [], closedEnvironmentIds: ['production'] });
            expect(projectClosedDeploymentEnvironments(page?.closedEnvironmentIds ?? [], [{
                environment: { id: 'production', protection: 'production' }, title: 'Production',
            }], new Map([['production', ['Release owner']]]), page?.askableVersionsByEnvironment)).toEqual([closed]);
        } finally {
            lease.release();
        }
    });
});
