import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { closeRemovedEnvironmentNoticesForHost } from './deploymentServiceHealthNotices';
import { createOwnServerDomainActions } from './targets/ownServer/ownServerDomainActions';

afterEach(() => { vi.restoreAllMocks(); });

type Account = ReturnType<typeof createPlainAccountArtifactHttpBoundary>;
type Environment = ReturnType<typeof createDeploymentEnvironmentDetailV1>['environment'];

/** Both addresses of one Environment have a failing check. */
async function openAlerts(account: Account, environment: Environment) {
    const store = createCredentialedAccountArtifactStore(account.credentials, { serverIdentityId: 'home' });
    for (const domainId of ['opening-hours', 'shop']) await runWithServerHttpBaseUrl('https://home.test', () => store.writeNotice({
        accountId: 'owner', title: `${domainId} needs attention`, type: 'update', healthPhase: 'open', resolved: false,
        body: 'Saved health check failed.', source: { kind: 'host', topic: 'service_health', subject: { kind: 'domain',
            environmentId: environment.id, targetLinkId: 'runtime', domainId, condition: 'domain_probe_failed' } },
        page: { kind: 'host', page: 'environment', targetLinkId: 'runtime',
            environment: { serverId: 'home', projectSourceId: environment.projectSourceId, environmentId: environment.id } },
    }));
}

const openAddresses = (account: Account) => [...account.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header)) as {
    healthPhase: string; source: { subject: { domainId: string } } })
    .filter(notice => notice.healthPhase === 'open').map(notice => notice.source.subject.domainId).sort();

// Its check can only say "unknown" from now on, so no later reading closes the alert.
it.each(['removed', 'still being removed'] as const)('closes the alert of an address that was removed, and only that one: %s', async outcome => {
    const account = createPlainAccountArtifactHttpBoundary();
    const { environment } = createDeploymentEnvironmentDetailV1();
    await openAlerts(account, environment);
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'opening-hours', environmentId: environment.id, targetLinkId: 'runtime',
        revision: 2, state: 'removing', createdByAccountId: 'owner', contentArtifactId: 'content', contentHeaderVersion: 1,
        contentBodyVersion: 1, createdAtMs: 1, updatedAtMs: 2, ...(outcome === 'removed' ? { deletedAtMs: 2 } : {}) });
    vi.spyOn(axios, 'request').mockImplementation(async () => ({ status: 200,
        data: { ok: true, environmentId: environment.id, revision: environment.revision + 1, domain } }));
    const deps = createDaemonDeploymentActionDeps({
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
        credentials: account.credentials, serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine-a',
        runtime: { async acquire() { throw new Error('The Home already settled this removal'); } } });
    const result = await deps.deploymentAction('deployments.domains.remove', { serverId: 'home', environmentId: environment.id,
        domainId: domain.id, expectedDomainRevision: 1, expectedRevision: environment.revision, requestKey: 'removal' },
        { actionRequestId: 'removal', operationAcceptance: { operationId: 'removal', accept() {} } });
    expect(result).toMatchObject({ ok: outcome === 'removed' });
    expect(openAddresses(account)).toEqual(outcome === 'removed' ? ['shop'] : ['opening-hours', 'shop']);
});

it('closes the alert of an address that went away with its stopped app while the Environment stays', async () => {
    const account = createPlainAccountArtifactHttpBoundary();
    const { environment } = createDeploymentEnvironmentDetailV1();
    await openAlerts(account, environment);
    const domains = [['opening-hours', 'runtime'], ['shop', 'another-target']].map(([id, targetLinkId]) => DeploymentDomainHeaderV1Schema.parse({
        v: 1, id, environmentId: environment.id, targetLinkId, revision: 1, state: 'active', contentArtifactId: `${id}-content`,
        contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1, provider: true }));
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected host request'); };
    const actions = createOwnServerDomainActions({ serverId: 'home', machineId: 'machine-a', credentials: account.credentials,
        serverHttpBaseUrl: 'https://home.test', storage: async () => ({ ok: true, environmentId: environment.id, revision: 1, domains, nextCursor: null }),
        open: async artifactId => ({ artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: 'deployment-domain.v1' },
            body: JSON.stringify({ hostname: 'app.example.test', target: { kind: 'provider' } }) }),
        retireProviderDomain: async ({ domain }) => ({ ok: true, environmentId: environment.id, revision: 1, domain: { ...domain, deletedAtMs: 2 } }),
        settleRemovedDomain: (domain, signal) => closeRemovedEnvironmentNoticesForHost({ credentials: account.credentials, serverId: 'home',
            serverHttpBaseUrl: 'https://home.test' }, domain.environmentId, signal, domain.id),
        dispatch: unexpected, readEnvironment: unexpected, readReceipt: unexpected, readInstallation: unexpected,
        createContent: unexpected, persistPreparedContent: unexpected, headers: unexpected });
    expect(await actions.retireEnvironment({ environmentId: environment.id, targetLinkId: 'runtime', expectedRevision: 1, requestKey: 'stop' }, {})).toBeNull();
    expect(openAddresses(account)).toEqual(['shop']);
});
