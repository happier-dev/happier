import { describe, expect, it } from 'vitest';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { ConnectedServiceRegistryEntry } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { connectedServiceProfileKey } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { maskAccountEmail, presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';

import { buildConnectedServicesIndexModel } from './buildConnectedServicesIndexModel';
import { presentConnectedServicesIndexAccount } from './presentConnectedServicesIndexAccount';

const SERVICE_ID = 'claude-subscription';
const ENTRY: ConnectedServiceRegistryEntry = {
    serviceId: SERVICE_ID, legacyServiceId: SERVICE_ID,
    service: { pluginId: 'happier.agent.claude', localId: SERVICE_ID },
    connectCommand: 'happier connect claude', supportsOauth: true, executable: true,
    projectedDescriptor: {
        id: SERVICE_ID, serviceId: SERVICE_ID, pluginId: 'happier.agent.claude', title: 'Example',
        provenance: 'external', sourceKind: 'installed', availability: { state: 'available', reason: 'resolved' },
        capabilities: [], diagnostics: [],
        authentication: { defaultModeId: 'oauth', modes: [
            { id: 'oauth', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' },
            { id: 'key', kind: 'manual', apiKey: true, outcomeReconciliation: 'none', fields: [] },
            { id: 'import', kind: 'manual', credentialOrigin: 'native_import', outcomeReconciliation: 'none', fields: [] },
        ] },
    },
};
const PROFILES = [
    { profileId: 'profile-id-42', status: 'connected' },
    { profileId: 'work', status: 'connected', providerEmail: 'work@example.com' },
    { profileId: 'named', status: 'connected', providerAccountId: 'provider-account-42' },
    { profileId: 'at-sign', status: 'connected', providerAccountId: 'provider@example.com' },
];

function presentLegacy(hidden: boolean, labelsByKey: Readonly<Record<string, string | undefined>> = {}) {
    // The live Collection index admits released V2 records through this same generated adapter.
    const model = buildConnectedServicesIndexModel({
        transport: 'legacy', entries: [ENTRY],
        qualifiedAccounts: [], qualifiedGroups: [],
        legacyServices: [{ serviceId: SERVICE_ID, profiles: PROFILES }],
        defaultAccountByServiceKey: {}, resolveLabel: () => 'Claude',
        resolveFallbackEntry: () => null,
        presentDiagnostics: () => ({ primary: null, supportDetails: null }), loadingLabel: 'Loading',
    });
    const sheet = model.sheets[0]!;
    return Object.fromEntries(sheet.accounts.map((account) => [
        account.accountId,
        presentConnectedServicesIndexAccount(sheet, account, labelsByKey, (input) => presentConnectedAccountIdentity({
            ...input, hidden, label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null,
        })),
    ]));
}

describe('presentConnectedServicesIndexAccount privacy for released profiles', () => {
    it('distinguishes unnamed accounts through the shared name owner, even when health order changes', () => {
        const profile: QualifiedConnectedAccountProfileV4 = {
            ref: { service: ENTRY.service!, accountId: 'second' },
            status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: 'credential-1', configurationReady: true, configurationRevision: null,
            scopes: [], providerIdentity: { accountId: 'opaque-provider-b' },
        };
        const model = buildConnectedServicesIndexModel({
            transport: 'advertised-v4', entries: [ENTRY],
            qualifiedAccounts: [profile, { ...profile, ref: { ...profile.ref, accountId: 'first' }, providerIdentity: { accountId: 'opaque-provider-a' } }],
            qualifiedGroups: [], legacyServices: [], defaultAccountByServiceKey: {}, resolveLabel: () => 'ChatGPT',
            resolveFallbackEntry: () => null, presentDiagnostics: () => ({ primary: null, supportDetails: null }), loadingLabel: 'Loading',
        });
        const sheet = model.sheets[0]!;
        const names = sheet.accounts.map((account) => presentConnectedServicesIndexAccount(sheet, account, {}, (input) => presentConnectedAccountIdentity({
            ...input, hidden: true, label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null,
        })).title);
        expect(new Set(names).size).toBe(2);
        const reversed = { ...sheet, accounts: [...sheet.accounts].reverse() };
        expect(reversed.accounts.map((account) => presentConnectedServicesIndexAccount(reversed, account, {}, (input) => presentConnectedAccountIdentity({
            ...input, hidden: true, label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null,
        })).title)).toEqual([...names].reverse());
    });
    it('keeps the provider UUID out of the subtitle when an email identifies a qualified account', () => {
        const profile: QualifiedConnectedAccountProfileV4 = {
            ref: { service: ENTRY.service!, accountId: 'internal-account-id' },
            status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: 'credential-1', configurationReady: true, configurationRevision: null,
            scopes: [], providerIdentity: { email: 'you@example.com', accountId: '00ae5eea-6286-48bc-b82a-30a5f8492864' },
        };
        const model = buildConnectedServicesIndexModel({
            transport: 'advertised-v4', entries: [ENTRY], qualifiedAccounts: [profile], qualifiedGroups: [],
            legacyServices: [], defaultAccountByServiceKey: {}, resolveLabel: () => 'Claude',
            resolveFallbackEntry: () => null, presentDiagnostics: () => ({ primary: null, supportDetails: null }),
            loadingLabel: 'Loading',
        });
        const sheet = model.sheets[0]!;
        const shown = presentConnectedServicesIndexAccount(sheet, sheet.accounts[0]!, {}, (input) => presentConnectedAccountIdentity({
            ...input, hidden: false, label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null,
        }));
        expect(shown.title).toBe('you@example.com');
        expect(shown.identityLabel).toBeNull();
        // The actual provider id remains available to intentional detail/support surfaces.
        expect(shown.accountIdLabel).toBe(profile.providerIdentity!.accountId);
    });

    it('masks an id fallback and an email used as a user label through the same privacy owner', () => {
        const presentation = presentLegacy(true, {
            [connectedServiceProfileKey({ serviceId: SERVICE_ID, profileId: 'work' })]: 'work@example.com',
            [connectedServiceProfileKey({ serviceId: SERVICE_ID, profileId: 'named' })]: 'Primary',
        });
        expect(presentation['profile-id-42']?.title).toBe('Claude account 2');
        expect(presentation.work?.title).toBe('wo•••@e•••.com');
        expect(presentation.named).toMatchObject({ title: 'Primary', identityLabel: null });
        expect(presentation['at-sign']?.title).toBe('Claude account');
    });

    it('preserves user names and restores released identities when privacy is off', () => {
        const labels = { [connectedServiceProfileKey({ serviceId: SERVICE_ID, profileId: 'named' })]: 'provider-account-42' };
        expect(presentLegacy(true, labels).named?.title).toBe('provider-account-42');
        const visible = presentLegacy(false, labels);
        expect(visible['profile-id-42']?.title).toBe('Claude account 2');
        expect(visible.work?.title).toBe('work@example.com');
        expect(visible.named).toMatchObject({ title: 'provider-account-42', identityLabel: null });
    });

    it('never promotes an old producer UUID display name and keeps its disambiguator short', () => {
        const providerId = '00ae5eea-6286-48bc-b82a-30a5f8492864';
        const profile: QualifiedConnectedAccountProfileV4 = {
            ref: { service: ENTRY.service!, accountId: 'internal-account-id' },
            status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: 'credential-1', configurationReady: true, configurationRevision: null,
            scopes: [], displayName: providerId, providerIdentity: { accountId: providerId },
        };
        const model = buildConnectedServicesIndexModel({
            transport: 'advertised-v4', entries: [ENTRY], qualifiedAccounts: [profile], qualifiedGroups: [],
            legacyServices: [], defaultAccountByServiceKey: {}, resolveLabel: () => 'ChatGPT',
            resolveFallbackEntry: () => null, presentDiagnostics: () => ({ primary: null, supportDetails: null }),
            loadingLabel: 'Loading',
        });
        const sheet = model.sheets[0]!;
        const shown = presentConnectedServicesIndexAccount(sheet, sheet.accounts[0]!, {}, (input) => presentConnectedAccountIdentity({
            ...input, hidden: false, label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null,
        }));
        expect(shown.title).toBe('ChatGPT account');
        expect(shown.identityLabel).toBe('00ae5•••64');
        expect(shown.accountIdLabel).toBe(providerId);
    });
});

describe('presentConnectedServicesIndexAccount list identity (Credentials rows: email as title, name beside the plan)', () => {
    function presentQualified(profiles: readonly QualifiedConnectedAccountProfileV4[], hidden = false) {
        const model = buildConnectedServicesIndexModel({
            transport: 'advertised-v4', entries: [ENTRY], qualifiedAccounts: [...profiles], qualifiedGroups: [],
            legacyServices: [], defaultAccountByServiceKey: {}, resolveLabel: () => 'ChatGPT',
            resolveFallbackEntry: () => null, presentDiagnostics: () => ({ primary: null, supportDetails: null }),
            loadingLabel: 'Loading',
        });
        const sheet = model.sheets[0]!;
        return Object.fromEntries(sheet.accounts.map((account) => [account.accountId, presentConnectedServicesIndexAccount(sheet, account, {}, (input) => presentConnectedAccountIdentity({
            ...input, hidden, label: input.label ?? null, email: input.email ?? null, accountId: input.accountId ?? null,
        }))]));
    }
    const base: QualifiedConnectedAccountProfileV4 = {
        ref: { service: ENTRY.service!, accountId: 'a' },
        status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: 'credential-1', configurationReady: true, configurationRevision: null, scopes: [],
    };

    it('leads a named subscription with its email and keeps the name for the subtitle', () => {
        const shown = presentQualified([{ ...base, displayName: 'Leeroy', providerIdentity: { email: 'leeroy@example.com' } }]);
        expect(shown.a).toMatchObject({ title: 'Leeroy', listTitle: 'leeroy@example.com', listName: 'Leeroy' });
    });

    it('keeps an unnamed subscription on its email with no name, and a key on its own name', () => {
        const shown = presentQualified([
            { ...base, providerIdentity: { email: 'ai1@example.com' } },
            { ...base, ref: { ...base.ref, accountId: 'k' }, authenticationModeId: 'key', kind: 'token', accessMode: 'apiKey', displayName: 'Work key', providerIdentity: { email: 'billing@example.com' } },
        ]);
        expect(shown.a).toMatchObject({ listTitle: 'ai1@example.com', listName: null });
        expect(shown.k).toMatchObject({ listTitle: 'Work key', listName: null, accessMode: { kind: 'apiKey', keySuffix: null } });
    });

    it('keeps device-issued and imported token accounts on their subscription identity', () => {
        const shown = presentQualified([
            { ...base, kind: 'token', accessMode: 'subscription', displayName: 'Personal', providerIdentity: { email: 'device@example.com' } },
            { ...base, ref: { ...base.ref, accountId: 'imported' }, authenticationModeId: 'import', kind: 'token',
                displayName: 'Work', providerIdentity: { email: 'imported@example.com' } },
        ]);
        expect(shown.a).toMatchObject({ listTitle: 'device@example.com', listName: 'Personal', accessMode: { kind: 'subscription' } });
        expect(shown.imported).toMatchObject({ listTitle: 'imported@example.com', listName: 'Work', accessMode: null });
    });

    it('shows a masked email and leaves out the name the provider gave while identities are hidden', () => {
        const shown = presentQualified([{ ...base, displayName: 'Leeroy', providerIdentity: { email: 'leeroy@example.com' } }], true);
        expect(shown.a).toMatchObject({ listTitle: maskAccountEmail('leeroy@example.com'), listName: null });
        expect(JSON.stringify(shown.a)).not.toMatch(/leeroy/i);
    });
});
