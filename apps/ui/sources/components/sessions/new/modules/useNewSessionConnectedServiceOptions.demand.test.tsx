import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { saveAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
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

    it('reads the launch Home’s connected account and credential revision when the focused Home differs', async () => {
        const focused = { serverId: 'focused-home', accountId: 'focused-account' };
        const target = { serverId: 'launch-home', accountId: 'launch-account' };
        const profile = (scope: typeof target, id: string, revision: string) => ({
            ...profileDefaults,
            id: scope.accountId,
            connectedAccountsV4: [{
                ref: { service: TEST_SERVICE, accountId: id },
                status: 'connected' as const,
                displayName: id, authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
                revisionSemantics: 'revisioned' as const, credentialRevision: revision, scopes: [], providerIdentity: {},
            }],
            connectedAccountGroupsV4: [QualifiedConnectedAccountGroupV4Schema.parse({
                v: 1, ref: { service: TEST_SERVICE, groupId: `${id}-pool` },
                displayName: `${id} pool`, incarnation: 'primary:1', generation: 2, runtimeStateRevision: 3,
                policy: {}, activeConnectedAccountId: null, state: {}, createdAt: 0, updatedAt: 0, members: [],
            })],
            connectedServiceCredentialRevisionsV1: [],
        });
        storage.setState({ profileScope: focused, profile: profile(focused, 'focused-profile', 'csr_abcdefghijklmnopqrstuv') });
        saveAccountProfile(target, profile(target, 'launch-profile', 'csr_bcdefghijklmnopqrstuvw'));

        const hook = await renderHook(() => useNewSessionConnectedServiceOptions({
            connectedAccounts: [],
            supportedServiceIds: [TEST_SERVICE_KEY],
            scope: target,
            resolveServiceTitle: () => 'OpenAI Codex',
        }));

        expect(hook.getCurrent().profileOptionsByServiceId[TEST_SERVICE_KEY]).toEqual([
            expect.objectContaining({ profileId: 'launch-profile' }),
        ]);
        expect(hook.getCurrent().groupOptionsByServiceId[TEST_SERVICE_KEY]).toEqual([
            expect.objectContaining({ groupId: 'launch-profile-pool' }),
        ]);
        expect(hook.getCurrent().accountProfile.connectedAccountsV4).toEqual([
            expect.objectContaining({ ref: { service: TEST_SERVICE, accountId: 'launch-profile' }, credentialRevision: 'csr_bcdefghijklmnopqrstuvw' }),
        ]);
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
