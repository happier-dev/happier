import { afterEach, describe, expect, it } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createUiAccountProviderUsage } from './accountProviderUsage';

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
afterEach(() => account.reset());

describe('Account Provider Saved Secret materialization', () => {
    it('carries Home scope refusal through Account Provider Test', async () => {
        const { serverId } = await account.restore({
            machines: [],
            httpAnswers: {
                'GET /v1/account/saved-secrets/resources/materials': {
                    status: 403,
                    body: { error: 'credential_scope_denied' },
                },
            },
        });
        const context = await captureLazyActionAccountContext(serverId);
        try {
            await expect(createUiAccountProviderUsage(context).probe({
                connectionId: 'pc_scope',
                contributionKey: null,
                endpointUrl: 'https://example.com/v1',
                publicHeaders: {},
                credentials: [{
                    savedSecretId: formatSharedSavedSecretRefV1('scope-test'),
                    destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
                }],
                primary: { path: '/models', parser: 'openai-models' },
                supplements: [],
            })).resolves.toMatchObject({
                status: 'error',
                error: { code: 'provider_secret_unavailable',
                    failureCause: { errorCode: 'credential_scope_denied', httpStatus: 403 } },
            });
        } finally {
            context.dispose();
        }
    });
});
