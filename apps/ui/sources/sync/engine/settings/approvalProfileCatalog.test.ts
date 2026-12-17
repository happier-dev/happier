import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

import { createArtifactReadBatchHttpResponse, createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { executeUiApprovalProfileChange, getApprovalProfileCatalogRows, readApprovalProfileCatalog } = await import('./approvalProfileCatalog');

const opened: ApprovalProfileContentV1 = { name: 'Assistant', unlistedDefault: 'off', actions: { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { enabled: true } } };

it('drops profiles it can no longer read instead of keeping them as if the Home were offline', async () => {
    /** Profiles whose content the Home refuses to this reader, as it does when it holds no readable content for them. */
    const refused = new Set<string>();
    const fixture = await createPlainArtifactHomeFixture(`https://profile-catalog-${Math.random().toString(36).slice(2)}.test`, {
        currentAccount: true,
        handleRequest: async (path, init) => {
            if (path !== '/v1/artifacts/read' || init?.method !== 'POST' || typeof init.body !== 'string') return null;
            const body = JSON.parse(init.body);
            if ('projection' in body || !body.artifactIds.some((id: string) => refused.has(id))) return null;
            return createArtifactReadBatchHttpResponse(body, artifactId => refused.has(artifactId)
                ? { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false }
                : null);
        },
    });
    const account = await captureLazyActionAccountContext(fixture.home.id);
    try {
        const created = await executeUiApprovalProfileChange(account, { kind: 'create', profile: opened });
        if (!created.ok) throw new Error(created.errorCode);
        const profile = created.profile!;
        expect((await readApprovalProfileCatalog(account)).map(row => row.id)).toEqual([profile.id]);
        const saved = await executeUiApprovalProfileChange(account, { kind: 'update', id: profile.id, expectedRevision: profile.revision,
            profile: { ...opened, name: 'Saved elsewhere' } });
        expect(saved.ok).toBe(true);

        refused.add(profile.id);
        // An editor still on the older revision loses its save, so the catalog reads the profiles again.
        const losing = await executeUiApprovalProfileChange(account, { kind: 'update', id: profile.id, expectedRevision: profile.revision,
            profile: { ...opened, name: 'Older editor' } });
        expect(losing).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });

        expect(getApprovalProfileCatalogRows(account.accountLifetime.scope)).toEqual([]);
        await expect(readApprovalProfileCatalog(account)).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    } finally {
        account.dispose();
        await fixture.dispose();
    }
});
