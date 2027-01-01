import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { connectedServiceProfileKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

await vi.hoisted(async () => {
    const { installConnectedServicesCommonModuleMocks } = await import('@/components/settings/connectedServices/connectedServicesTestHelpers');
    installConnectedServicesCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
});
afterEach(() => { resetRuntimeFetch(); vi.restoreAllMocks(); });

describe('captured Account connected-service Action inventory', () => {
    it('projects the requested Home profile and canonical labels without borrowing ambient Settings or profile', async () => {
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        setRuntimeFetch(home.request);
        const target = await home.addHome({ name: 'Inventory target', serverUrl: 'https://inventory-target.test',
            accountId: 'target-owner', currentAccount: true, active: false });
        home.answer(target, 'GET /v1/account/encryption/currentness', { body: { mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
        await home.addHome({ name: 'Ambient Home', serverUrl: 'https://inventory-ambient.test',
            accountId: 'ambient-owner', currentAccount: true });
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const account = { service, accountId: 'work' };
        const connectedAccount = { ref: account, displayName: 'Native target name', status: 'connected' as const,
            authenticationModeId: 'oauth', revisionSemantics: 'revisioned' as const,
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false,
            configurationRevision: null, scopes: [] };
        home.answer(target, '/v1/account/profile', { body: { ...profileDefaults, id: 'target-owner',
            connectedAccountsV4: [connectedAccount,
                ...(['connected', 'needs_reauth', 'connected'] as const).map((status, index) => ({ ...connectedAccount,
                    ref: { service, accountId: `acct_unnamed_${index}` }, displayName: undefined, status }))],
            connectedAccountGroupsV4: [] } });
        home.answer(target, 'GET /v1/account/entity-rows/connected-metadata/presentation', { body: {
            status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, entries: [
                { v: 1, subject: { kind: 'account', account }, label: 'Canonical target name' },
            ] } },
        } });
        home.answer(target, 'GET /v1/account/entity-rows/connected-metadata/acknowledgements', { body: {
            status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, entries: [] } },
        } });
        const { storage } = await import('@/sync/domains/state/storage');
        const original = storage.getState();
        const ambientSettings = { ...original.settings, connectedServicesProfileLabelByKey: {
            [connectedServiceProfileKey({ serviceId: buildQualifiedPluginContributionKey(service), profileId: account.accountId })]: 'Ambient Settings name',
        } };
        storage.setState({ profile: { ...profileDefaults, id: 'ambient-owner',
            connectedAccountsV4: [{ ...connectedAccount, displayName: 'Ambient private name' }], connectedAccountGroupsV4: [] },
            settings: ambientSettings });
        try {
            const { listSpawnConnectedServicesForActions } = await import('./agentInventoryActionDeps');
            const result = await listSpawnConnectedServicesForActions({ agentId: 'codex', serverId: target });
            expect(result).toMatchObject({ profileOptionsByServiceId: {
                'happier.agent.codex/openai-codex': expect.arrayContaining([
                    expect.objectContaining({ profileId: 'work', label: 'Canonical target name' })]),
            } });
            // A choice carries the name the App shows; an account without one keeps its number in the full list, never its id.
            expect(result).toMatchObject({ items: [
                { value: 'happier.agent.codex/openai-codex:profile:work', label: 'Canonical target name' },
                { value: 'happier.agent.codex/openai-codex:profile:acct_unnamed_0', label: 'ChatGPT account' },
                { value: 'happier.agent.codex/openai-codex:profile:acct_unnamed_2', label: 'ChatGPT account 3' },
            ] });
            expect(JSON.stringify(result)).not.toContain('Ambient');
            expect(home.requestsFor('/v1/account/profile')).toEqual([expect.objectContaining({ serverId: target })]);
        } finally {
            storage.setState({ profile: original.profile, settings: original.settings });
            await home.reset();
        }
    });

    it('names an account from 0.2 by the word typed there, although its Settings hold no label', async () => {
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        setRuntimeFetch(home.request);
        const target = await home.addHome({ name: 'Upgraded Home', serverUrl: 'https://inventory-upgraded.test',
            accountId: 'upgraded-owner', currentAccount: true });
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        home.answer(target, '/v1/account/profile', { body: { ...profileDefaults, id: 'upgraded-owner',
            connectedAccountsV4: ['default', 'fixture-alpha', 'ca_0b8f6a52-3c1d-4e7f-9a20-5d6c7b8a9f01'].map(accountId => ({
                ref: { service, accountId }, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced',
                credentialRevision: null, configurationReady: false, configurationRevision: null, scopes: [] })),
            connectedAccountGroupsV4: [] } });
        const route = '/v1/account/entity-rows/connected-metadata';
        home.answer(target, `GET ${route}/presentation`, { body: { status: 'absent' } });
        home.answer(target, `POST ${route}/presentation`, { body: { status: 'updated', revision: 1, cursor: 1 } });
        home.answer(target, `GET ${route}/acknowledgements`, { body: { status: 'deleted', revision: 1 } });
        try {
            const { listSpawnConnectedServicesForActions } = await import('./agentInventoryActionDeps');
            const result = await listSpawnConnectedServicesForActions({ agentId: 'codex', serverId: target });
            expect(result).toMatchObject({ items: [{ label: 'ChatGPT account' }, { label: 'fixture-alpha' }, { label: 'ChatGPT account 2' }] });
        } finally { await home.reset(); }
    });
});
