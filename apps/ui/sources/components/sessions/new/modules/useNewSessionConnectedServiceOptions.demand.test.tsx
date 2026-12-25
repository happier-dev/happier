import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { useNewSessionConnectedServiceOptions } from './useNewSessionConnectedServiceOptions';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

const TEST_SERVICE = { pluginId: 'happier.openai', localId: 'openai-codex' } as const;
const TEST_SERVICE_KEY = 'happier.openai/openai-codex';

describe('useNewSessionConnectedServiceOptions metadata demand', () => {
    beforeEach(() => {
        storage.setState({
            profile: {
                ...profileDefaults,
                id: 'acc-empty-metadata-demand',
                connectedAccountsV4: [],
                connectedAccountGroupsV4: [],
                connectedServiceCredentialRevisionsV1: [],
            },
        });
    });

    afterEach(() => {
        standardCleanup();
        resetRuntimeFetch();
    });

    it('reads zero connected-metadata rows when the Account has no connected accounts or pools, then reads once a connected account arrives', async () => {
        const metadataPaths: string[] = [];
        const restored = await restoreServerAccountForTest({
            serverUrl: 'https://metadata-demand.example.test',
            accountId: 'acc-empty-metadata-demand',
            request: async (url) => {
                const parsed = new URL(String(url));
                if (parsed.pathname === '/v1/account/encryption/currentness') {
                    return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                }
                if (parsed.pathname === '/v1/account/encryption') {
                    return Response.json({ mode: 'plain', updatedAt: 0 });
                }
                if (parsed.pathname === '/v2/account/settings') {
                    return Response.json({ version: 1, content: { t: 'plain', v: {} } });
                }
                if (parsed.pathname.startsWith('/v1/account/entity-rows/connected-metadata/')) {
                    metadataPaths.push(parsed.pathname);
                    return Response.json({ status: 'absent' });
                }
                return null;
            },
        });
        const scope = { serverId: restored.home.id, accountId: 'acc-empty-metadata-demand' };

        const hook = await renderHook(
            () => useNewSessionConnectedServiceOptions({
                connectedAccounts: [],
                supportedServiceIds: [TEST_SERVICE_KEY],
                scope,
                resolveServiceTitle: () => 'OpenAI Codex',
            }),
        );

        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(metadataPaths).toEqual([]);

        await act(async () => {
            storage.setState({
                profile: {
                    ...storage.getState().profile,
                    connectedAccountsV4: [{
                        ref: { service: TEST_SERVICE, accountId: 'work' },
                        status: 'connected',
                        displayName: 'Work', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
                        revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv', scopes: [],
                        providerIdentity: { email: 'work@example.test' },
                    }],
                },
            });
        });

        await waitForHomeGovernance(() => {
            expect(metadataPaths).toContain('/v1/account/entity-rows/connected-metadata/presentation');
        });
        expect(hook.getCurrent().accountProfile.connectedAccountsV4).toHaveLength(1);
    });
});
