import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';

import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { executeUiApprovalProfileChange } from './approvalProfileCatalog';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();

it('classifies a profile rename on its Artifact write and only updates connections after a rule change', async () => {
    const home = await createPlainArtifactHomeFixture('https://profile-connection-edit.test', {
        currentAccount: true,
        handleRequest: async path => path === ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1 ? Response.json({ updatedCount: 0 }) : null,
    });
    try {
        const account = await captureLazyActionAccountContext(home.home.id);
        try {
            const profile = { name: 'Before', unlistedDefault: 'off' as const, actions: {
                [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { enabled: true },
            } };
            const created = await executeUiApprovalProfileChange(account, { kind: 'create', profile });
            if (!created.ok) throw new Error(created.errorCode);
            const { id, revision } = created.result.profileChange;
            const path = `/v1/artifacts/${id}`;
            const renamed = await executeUiApprovalProfileChange(account, {
                kind: 'update', id, expectedRevision: revision, profile: { ...profile, name: 'After' },
            });
            if (!renamed.ok) throw new Error(renamed.errorCode);
            expect(home.requests.filter(request => request.method === 'POST' && request.path.startsWith(path)))
                .toEqual([{ method: 'POST', path: `${path}?approvalProfileRulesChange=none` }]);
            expect(home.requests.filter(request => request.path === ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1)).toHaveLength(0);

            const narrowed = await executeUiApprovalProfileChange(account, {
                kind: 'update', id, expectedRevision: renamed.result.profileChange.revision,
                profile: { ...profile, name: 'After', actions: {} },
            });
            expect(narrowed).toMatchObject({ ok: true, profile: { id, profile: { name: 'After', actions: {} } } });
            expect(home.requests.filter(request => request.method === 'POST' && request.path === path)).toHaveLength(1);
            expect(home.requests.filter(request => request.path === ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1)).toHaveLength(1);
        } finally {
            account.dispose();
        }
    } finally {
        await home.dispose();
    }
});
