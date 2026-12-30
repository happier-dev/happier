import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { deploymentVersionQuestionSubjectKey } from '@/components/inbox/deploymentVersionQuestionNoticeText';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { encodeBase64 } from '@/encryption/base64';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useDeploymentVersionQuestionSubjects } = await import('./useDeploymentVersionQuestionSubjects');

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

it('opens the private title and the Environment name of a question that only the reader may read', async () => {
    const accountId = 'nora', serverIdentityId = `srv_${'7'.repeat(32)}`;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const { serverId } = await addSealingAccountHomeForTests(homes, { name: 'Shop', serverUrl: 'https://question.test', serverIdentityId, accountId,
        credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') } });
    const writer = await captureLazyActionAccountContext(serverId);
    const header = createDeploymentEnvironmentHeaderV1({ id: 'production', serverId: serverIdentityId, projectSourceId: 'site', owner: { kind: 'account', accountId }, contentArtifactId: 'env-production' });
    const named = await writer.createArtifactDocument({ artifactId: header.contentArtifactId, header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Shop window' }, body: '{}' });
    const words = await writer.createArtifactDocument({ header: { environmentId: 'production', kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'A note with a gift' },
        body: JSON.stringify({ title: 'A note with a gift', sentence: null, choices: [] }) });
    writer.dispose();
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: { items: [{ mayChange: true, revision: 1, changedAtMs: 1, production: true, lastAskedOnDay: null, key: 'gift-note',
        environmentId: 'production', environmentName: 'production', content: { artifactId: words.artifactId, ...words.revision },
        serving: { originalVersionId: 'a', versions: [{ id: 'a', value: { kind: 'text', text: 'A' } }], rules: [], allowedOrigins: [], test: null } }] } });
    homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, coverage: 'complete', nextCursor: null,
        items: [{ ...header, contentHeaderVersion: named.revision.headerVersion, contentBodyVersion: named.revision.bodyVersion }] } });
    const environment = { serverId: serverIdentityId, projectSourceId: 'site', environmentId: 'production' };
    const notices = ['gift-note', 'gone'].map((versionKey) => {
        const artifact = createAccountNoticeArtifactFixture({ header: { type: 'decision', source: { kind: 'host', topic: 'deployment_version_question' },
            page: { kind: 'host', page: 'deployment_version_question', askerAccountId: 'sam', versionKey, environment } } });
        return { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.rawHeader) };
    });
    const read = await renderHook(() => useDeploymentVersionQuestionSubjects(notices, serverId));
    await vi.waitFor(() => expect(read.getCurrent()).not.toBeNull());
    const subject = (versionKey: string) => read.getCurrent()?.get(deploymentVersionQuestionSubjectKey({ environment, versionKey }));
    expect(subject('gift-note')).toEqual({ title: 'A note with a gift', environmentName: 'Shop window' });
    expect(subject('gone')).toEqual({ title: null, environmentName: 'Shop window' });
    expect(homes.requests.filter((request) => request.path === DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toHaveLength(1);
});
