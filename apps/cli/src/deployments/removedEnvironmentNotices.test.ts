import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';

afterEach(() => { vi.restoreAllMocks(); });

// No teardown receipt settles for these two, so nothing else tells the notice store that the Environment is gone.
it.each(['deleted', 'nothing was ever deployed', 'refused'] as const)('leaves the right alerts open when an Environment is removed: %s', async removal => {
    const account = createPlainAccountArtifactHttpBoundary();
    const environment = createDeploymentEnvironmentDetailV1();
    const { id, revision } = environment.environment;
    const store = createCredentialedAccountArtifactStore(account.credentials, { serverIdentityId: 'home' });
    for (const environmentId of [id, 'another-environment']) await runWithServerHttpBaseUrl('https://home.test', () => store.writeNotice({
        accountId: 'owner', title: `${environmentId}: deployment failed`, type: 'update', healthPhase: 'open', resolved: false,
        body: 'Outcome: failed.', source: { kind: 'host', topic: 'service_health',
            subject: { kind: 'environment', environmentId, targetLinkId: 'runtime', condition: 'deployment_failed' } },
        page: { kind: 'host', page: 'environment', targetLinkId: 'runtime',
            environment: { serverId: 'home', projectSourceId: environment.environment.projectSourceId, environmentId } },
    }));
    vi.spyOn(axios, 'request').mockImplementation(async request => request.method === 'GET'
        ? { status: 200, data: { ok: true, environment: environment.environment, secretScope: environment.secretScope,
            targetLinks: environment.targetLinks.map(item => item.targetLink) } }
        : removal === 'refused' ? { status: 409, data: { ok: false, error: 'deployment_conflict' } }
        : { status: 200, data: { ok: true, environmentId: id, revision: revision + 1,
            ...(removal === 'deleted' ? { detached: false } : { nothingDeployed: true, environmentRemoved: true }) } });
    const deps = createDaemonDeploymentActionDeps({
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
        credentials: account.credentials, serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine-a',
        runtime: { async acquire() { throw new Error('A removal without a receipt has no native effect'); } } });
    const address = { serverId: 'home', environmentId: id, expectedRevision: revision, requestKey: 'removal' };
    const result = removal === 'nothing was ever deployed'
        ? await deps.deploymentAction('deployments.teardown', { ...address, reason: 'manual', removeEnvironment: true, nothingDeployed: true,
            targetLinkId: environment.targetLinks[0]!.targetLink.id, expectedTargetLinkRevision: environment.targetLinks[0]!.targetLink.revision }, {})
        : await deps.deploymentAction('deployments.environments.delete', { ...address, teardownDeploymentIds: [] }, {});
    expect(result).toMatchObject({ ok: removal !== 'refused' });
    const open = [...account.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header)) as {
        healthPhase: string; resolved: boolean; source: { subject: { environmentId: string } } })
        .filter(header => header.healthPhase === 'open' && !header.resolved).map(header => header.source.subject.environmentId).sort();
    expect(open).toEqual(removal === 'refused' ? ['another-environment', id].sort() : ['another-environment']);
});
