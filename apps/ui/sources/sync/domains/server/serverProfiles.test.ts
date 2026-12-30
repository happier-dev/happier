import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Import-time defaults (Account service, Cloud identity) also model an unconfigured source build.
vi.hoisted(() => vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', ''));
import { MMKV } from 'react-native-mmkv';
import * as React from 'react';
import { renderHook, standardCleanup } from '@/dev/testkit';

import { scopedStorageId } from '@/utils/system/storageScope';
import { resolveTranscriptSessionBoardItemReference } from '@/components/sessions/transcript/references/transcriptSessionBoardItemReference';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';

import * as profiles from './serverProfiles';
import { ALL_HOMES_SELECTION_TARGET_ID } from './selection/allHomesSelectionTarget';
import * as selection from './selection/homeViewSelectionState';
import * as resolver from './selection/serverSelectionResolver';

function randomScope(): string {
    return `test_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function stubWebRuntime(
    origin: string,
    options: Readonly<{ locks?: boolean }> = {},
) {
    const store = new Map<string, string>();
    type StorageChange = Pick<StorageEvent, 'key'> & Partial<Pick<StorageEvent, 'oldValue' | 'newValue'>>;
    const storageListeners = new Set<(event: StorageChange) => void>();
    const storage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, String(v)),
        removeItem: (k: string) => void store.delete(k),
        clear: () => void store.clear(),
    };
    vi.stubGlobal('sessionStorage', {
        ...storage,
    });
    let hostname = '';
    try {
        hostname = new URL(origin).hostname;
    } catch {
        hostname = '';
    }
    vi.stubGlobal('window', {
        location: { origin, hostname },
        localStorage: storage,
        addEventListener: (type: string, listener: (event: StorageChange) => void) => {
            if (type === 'storage') storageListeners.add(listener);
        },
        removeEventListener: (type: string, listener: (event: StorageChange) => void) => {
            if (type === 'storage') storageListeners.delete(listener);
        },
    });
    vi.stubGlobal('document', {});
    if (options.locks !== false) {
        const lockTails = new Map<string, Promise<void>>();
        vi.stubGlobal('navigator', {
            locks: {
                request: <T>(name: string, callback: () => T | PromiseLike<T>): Promise<T> => {
                    const previous = lockTails.get(name) ?? Promise.resolve();
                    const result = previous.then(callback);
                    lockTails.set(name, result.then(() => undefined, () => undefined));
                    return result;
                },
            },
        });
    } else {
        vi.stubGlobal('navigator', {});
    }
    return {
        store,
        emitStorage: (key: string | null, oldValue?: string | null, newValue = key === null ? null : store.get(key) ?? null) => {
            const event = oldValue === undefined ? { key } : { key, oldValue, newValue };
            for (const listener of storageListeners) listener(event);
        },
    };
}

function stubWebRuntimeWithRuntimeConfig(origin: string, runtimeConfig: Record<string, unknown>) {
    let hostname = '';
    try {
        hostname = new URL(origin).hostname;
    } catch {
        hostname = '';
    }
    vi.stubGlobal('window', {
        location: { origin, hostname },
        __HAPPIER_WEB_RUNTIME_CONFIG__: runtimeConfig,
    });
    vi.stubGlobal('document', {});
}

// Cases share one owner instance, isolated by its reset seam (afterEach) and a fresh random
// storage scope. A separate instance is loaded only where a second live module is the contract
// (another tab) or for the cross-tab storage observer, which the reset seam does not uninstall.
async function importSeparateInstance() {
    vi.resetModules();
    return await import('./serverProfiles');
}

describe('serverProfiles', () => {
    it('does not materialize a build default before explicit Home admission', () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = 'https://baked-default.example.test';
        const runtime = stubWebRuntime('https://ui.example.test');
        Object.assign(window.location, { href: 'https://ui.example.test/?server=https%3A%2F%2Fnew-home.example.test' });

        // Background discovery must have no unconfirmed default to identity-bind.
        expect(profiles.listServerProfiles()).toEqual([]);
        expect(profiles.listServerProfiles()).toEqual([]);
        expect(runtime.store.size).toBe(0);
        Object.assign(window.location, { href: 'https://ui.example.test/' });
        expect(profiles.getActiveServerUrl()).toBe('https://baked-default.example.test');
    });

    it('retains a locked organization Home over a supplied browser entry', () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = 'https://baked-default.example.test';
        stubWebRuntime('https://ui.example.test');
        vi.stubGlobal('isTauri', true);
        Object.assign(window.location, { href: 'https://ui.example.test/?server=https%3A%2F%2Fnew-home.example.test' });
        Object.assign(window, { __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example',
                home: { url: 'https://company.example.test', locked: true } }),
        } });

        expect(profiles.listServerProfiles().map((profile) => profile.serverUrl)).toEqual(['https://company.example.test']);
        expect(profiles.getActiveServerUrl()).toBe('https://company.example.test');
    });

    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    const previousServerContext = process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
    const previousCanonicalServerUrl = process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
    const previousServerUrl = process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
    const previousLegacyGenericServerUrl = process.env.EXPO_PUBLIC_SERVER_URL;
    const previousPreconfigured = process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
    const previousBuildFeaturesDeny = process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;

    // This owner's cases model an unconfigured source build; the UI test env otherwise
    // carries the official build profile. Cases needing a profile stub their own.
    beforeEach(() => { vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', ''); });

    afterEach(() => {
        standardCleanup();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        if (previousServerContext === undefined) delete process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
        else process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = previousServerContext;
        if (previousCanonicalServerUrl === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        else process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = previousCanonicalServerUrl;
        if (previousServerUrl === undefined) delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        else process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = previousServerUrl;
        if (previousLegacyGenericServerUrl === undefined) delete process.env.EXPO_PUBLIC_SERVER_URL;
        else process.env.EXPO_PUBLIC_SERVER_URL = previousLegacyGenericServerUrl;
        if (previousPreconfigured === undefined) delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        else process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS = previousPreconfigured;
        if (previousBuildFeaturesDeny === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
        else process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = previousBuildFeaturesDeny;
        profiles.resetServerProfilesRuntimeForTests();
    });

    it('withholds the baked Home while an explicit new Home awaits admission', () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = 'https://baked-default.example.test';
        stubWebRuntime('https://ui.example.test');
        Object.assign(window.location, { href: 'https://ui.example.test/?server=https%3A%2F%2Fnew-home.example.test' });

        expect(profiles.getActiveServerSnapshot()).toMatchObject({ serverId: '', serverUrl: '' });
        expect(profiles.getActiveServerUrl()).toBe('');
        expect(profiles.listServerProfiles().some((profile) => profile.serverUrl === 'https://new-home.example.test')).toBe(false);
        Object.assign(window.location, { href: 'https://ui.example.test/' });
        expect(profiles.getActiveServerUrl()).toBe('https://baked-default.example.test');
    });

    it('retains the admitted entry origin after query cleanup and descriptor reconciliation, until another Home is selected', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('https://ui.example.test');
        const selectedUrl = 'http://happier-qa.localhost:3033';
        const home = await profiles.upsertServerProfile({ serverUrl: selectedUrl, source: 'url' });
        await profiles.setActiveServerId(home.id, { scope: 'tab' });
        await profiles.setServerProfileIdentityForUrl(selectedUrl, 'srv_entry_qa');
        Object.assign(window.location, { href: `https://ui.example.test/?server=${encodeURIComponent(selectedUrl)}` });
        Object.assign(window, { history: { state: null,
            replaceState: (_state: unknown, _title: string, relativeUrl: string) => {
                Object.assign(window.location, { href: new URL(relativeUrl, window.location.href).href });
            } } });
        const { commitWebServerUrlOverride } = await import('./url/bootstrapActiveServerFromWebLocation');
        await commitWebServerUrlOverride({ action: { kind: 'cleanup_only', serverUrl: selectedUrl },
            refreshAuth: async () => {}, switchServer: async () => {} });
        await profiles.reconcileServerProfileHomeConnectionDescriptor({ serverUrl: selectedUrl,
            observedServerIdentityId: 'srv_entry_qa', observation: 'exact', descriptor: {
                v: 1, homeServerIdentityId: 'srv_entry_qa', canonicalServerUrl: selectedUrl, revision: 1,
                endpoints: [{ kind: 'https', url: 'https://historical-qa.example.test:9443' }],
            } });
        // A plain-HTTP address of a Home saved with its identity waits for the carrier policy's check.
        expect(profiles.getActiveServerSnapshot()).toMatchObject({ serverUrl: selectedUrl });
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
        expect(profiles.getSavedHomeConnectionSnapshot({ serverIdentityId: 'srv_entry_qa', canonicalServerUrl: selectedUrl }))
            .toMatchObject({ runtimeOrigin: selectedUrl });
        const other = await profiles.upsertServerProfile({ serverUrl: 'https://other-home.example.test', source: 'manual' });
        await profiles.setActiveServerId(other.id, { scope: 'tab' });
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(other.serverUrl);
        await profiles.setActiveServerId(home.id, { scope: 'tab' });
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
    });

    it.each(['canonical move', 'saved alternate'] as const)('follows a %s from another tab after consuming a Home link', async (move) => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const runtime = stubWebRuntime('https://ui.example.test');
        const firstAddress = 'https://first-home.example.test';
        const nextAddress = 'https://next-home.example.test';
        const serverIdentityId = 'srv_open_entry_moved';
        const firstDescriptor = { v: 1 as const, homeServerIdentityId: serverIdentityId,
            canonicalServerUrl: firstAddress, revision: 1, endpoints: [{ kind: 'https' as const, url: firstAddress }] };
        const home = await profiles.adoptHomeProfile({ descriptor: firstDescriptor, source: 'manual' });
        const otherTab = await importSeparateInstance();
        await otherTab.setActiveServerId(home.id, { scope: 'device' });
        Object.assign(window.location, { href: `https://ui.example.test/?server=${encodeURIComponent(firstAddress)}` });
        Object.assign(window, { history: { state: null,
            replaceState: (_state: unknown, _title: string, relativeUrl: string) => {
                Object.assign(window.location, { href: new URL(relativeUrl, window.location.href).href });
            } } });
        otherTab.consumeWebServerUrlOverrideFromLocation({ serverUrl: firstAddress, retainSelection: true });
        expect(otherTab.readWebServerEntry()).toEqual({ serverUrl: firstAddress, isAdmitted: true });
        const before = otherTab.captureActiveServerRuntimeTarget();
        const listener = vi.fn<Parameters<typeof otherTab.subscribeActiveServer>[0]>();
        const unsubscribe = otherTab.subscribeActiveServer(listener);
        try {
            await profiles.adoptHomeProfile(move === 'canonical move' ? {
                descriptor: { ...firstDescriptor, canonicalServerUrl: nextAddress, revision: 2,
                    endpoints: [{ kind: 'https', url: nextAddress }] },
                source: 'manual', descriptorAuthority: 'current_connection_observation',
            } : {
                descriptor: firstDescriptor, source: 'manual',
                addressSelection: { serverIdentityId, enteredUrl: nextAddress, canonicalServerUrl: firstAddress, useCanonical: false },
            });
            runtime.emitStorage(`${scopedStorageId('server-profiles', scope)}:server-state-v1`);
            expect(otherTab.getSavedHomeConnectionAddress({ serverIdentityId,
                canonicalServerUrl: move === 'canonical move' ? nextAddress : firstAddress })).toBe(nextAddress);
            expect(otherTab.captureActiveServerRuntimeTarget()).toEqual({ serverId: before.serverId, generation: before.generation + 1 });
            expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ serverId: before.serverId }), { followsOtherTab: false });
        } finally { unsubscribe(); }
    });

    it('withholds a supplied entry address of an Iroh Home until its carrier publishes it, and still names it as the entry', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('https://ui.example.test');
        const enteredUrl = 'http://192.0.2.10:3005';
        const canonicalServerUrl = 'https://canonical-home.example.test';
        const serverIdentityId = 'srv_iroh_entry';
        Object.assign(window.location, { href: `https://ui.example.test/?server=${encodeURIComponent(enteredUrl)}` });
        Object.assign(window, { history: { state: null,
            replaceState: (_state: unknown, _title: string, relativeUrl: string) => {
                Object.assign(window.location, { href: new URL(relativeUrl, window.location.href).href });
            } } });
        const home = await profiles.adoptHomeProfile({
            source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: canonicalServerUrl }] },
            addressSelection: { serverIdentityId, enteredUrl, canonicalServerUrl, useCanonical: false },
        });
        await profiles.setActiveServerId(home.id, { scope: 'tab' });
        const unproven = () => {
            const snapshot = profiles.getActiveServerSnapshot();
            expect(snapshot).toMatchObject({ serverId: serverIdentityId, serverUrl: canonicalServerUrl });
            expect(snapshot.runtimeOrigin).toBeUndefined();
            expect(snapshot.carrier).toBeUndefined();
            expect(profiles.readWebServerEntry()).toEqual({ serverUrl: enteredUrl, isAdmitted: true });
            // The carrier policy still receives the address to prove.
            expect(profiles.getSavedHomeConnectionSnapshot({ serverIdentityId, canonicalServerUrl })).toMatchObject({ runtimeOrigin: enteredUrl });
        };
        unproven();
        profiles.consumeWebServerUrlOverrideFromLocation({ serverUrl: enteredUrl, retainSelection: true });
        expect(window.location.href).toBe('https://ui.example.test/');
        unproven();

        expect(profiles.publishActiveServerRuntimeOrigin({ target: profiles.captureActiveServerRuntimeTarget(),
            leaseId: 'proven-entry', runtimeOrigin: enteredUrl, carrier: 'https' })).toBe(true);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({ runtimeOrigin: enteredUrl, carrier: 'https' });
    });

    it.each([true, false])('publishes an admitted supplied address with useCanonical=%s', async (useCanonical) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('https://ui.example.test');
        const enteredUrl = 'https://entered-home.example.test';
        const canonicalServerUrl = 'https://canonical-home.example.test';
        const serverIdentityId = 'srv_admitted_entry';
        Object.assign(window.location, { href: `https://ui.example.test/?server=${encodeURIComponent(enteredUrl)}` });
        const home = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            source: 'url',
            addressSelection: { serverIdentityId, enteredUrl, canonicalServerUrl, useCanonical },
        });
        await profiles.setActiveServerId(home.id, { scope: 'tab' });
        const snapshot = profiles.getActiveServerSnapshot();
        expect(snapshot).toMatchObject({
            serverId: serverIdentityId,
            serverUrl: canonicalServerUrl,
        });
        expect(snapshot.runtimeOrigin ?? snapshot.serverUrl).toBe(useCanonical ? canonicalServerUrl : enteredUrl);
        await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: canonicalServerUrl,
            observedServerIdentityId: serverIdentityId,
            descriptor: {
                v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl, revision: 1,
                endpoints: [{ kind: 'https', url: canonicalServerUrl }],
            },
            observation: 'exact',
        });
        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.getSavedHomeConnectionAddress({ serverIdentityId, canonicalServerUrl }))
            .toBe(useCanonical ? canonicalServerUrl : enteredUrl);
    });

    it('keeps a saved Keep for a web link that names the canonical address', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('https://ui.example.test');
        const enteredUrl = 'https://entered-home.example.test';
        const canonicalServerUrl = 'https://canonical-home.example.test';
        const serverIdentityId = 'srv_keep_canonical_link';
        const home = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            source: 'url',
            addressSelection: { serverIdentityId, enteredUrl, canonicalServerUrl, useCanonical: false },
        });
        Object.assign(window.location, { href: `https://ui.example.test/?server=${encodeURIComponent(canonicalServerUrl)}` });
        await profiles.setActiveServerId(home.id, { scope: 'tab' });
        const snapshot = profiles.getActiveServerSnapshot();
        expect(snapshot.runtimeOrigin ?? snapshot.serverUrl).toBe(enteredUrl);
        expect(profiles.getSavedHomeConnectionAddress({ serverIdentityId, canonicalServerUrl })).toBe(enteredUrl);
    });

    it('retains an admitted URL connection when the first authenticated descriptor establishes a different canonical audience', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const enteredUrl = 'http://192.0.2.55:3035';
        const canonicalServerUrl = 'http://configured-home.localhost:3035';
        const serverIdentityId = 'srv_admitted_url_descriptor';
        const home = await profiles.upsertServerProfile({ serverUrl: enteredUrl, source: 'url' });
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        await profiles.setServerProfileIdentityForUrl(enteredUrl, serverIdentityId);
        const descriptor = {
            v: 1 as const, homeServerIdentityId: serverIdentityId, canonicalServerUrl, revision: 2,
            endpoints: [{ kind: 'https' as const, url: canonicalServerUrl }],
        };

        const reconciled = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: enteredUrl,
            observedServerIdentityId: serverIdentityId,
            descriptor,
            observation: 'exact',
        });

        expect(reconciled.kind).toBe('applied');
        expect(profiles.getServerProfileById(serverIdentityId)).toMatchObject({
            serverUrl: canonicalServerUrl, canonicalServerUrl, homeConnectionDescriptor: descriptor,
            addressSelection: { serverIdentityId, enteredUrl, canonicalServerUrl, useCanonical: false },
        });
        const target = { serverIdentityId, canonicalServerUrl };
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe(enteredUrl);
        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.getActiveServerSnapshot()).toMatchObject({ serverId: serverIdentityId, serverUrl: canonicalServerUrl });
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe(enteredUrl);
        expect(profiles.buildHomeConnectionDescriptorForProfile(profiles.getServerProfileById(serverIdentityId)!)).toEqual(descriptor);
    });

    it('migrates focused Home selection into device-global state once', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, homeAState());
        const first = await profiles.migrateHomeViewStateFromSettings({
            serverSelectionGroups: [{ id: 'g', name: 'Group', serverIds: ['home-a', 'home-a'] }],
            serverSelectionActiveTargetKind: 'group',
            serverSelectionActiveTargetId: 'g',
        });
        const second = await profiles.migrateHomeViewStateFromSettings({
            serverSelectionGroups: [{ id: 'other', name: 'Other', serverIds: ['home-b'] }],
            serverSelectionActiveTargetKind: 'server',
            serverSelectionActiveTargetId: 'srv_home_b_marker_1',
        });
        expect(first).toMatchObject({ activeTargetKind: 'group', activeTargetId: 'g' });
        expect(second).toEqual(first);
        expect(profiles.loadHomeViewState()).toEqual(first);
    });

    it('maps Home aliases and keeps not-yet-adopted Home ids during scoped migration', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, homeAState());

        const migrated = await profiles.migrateHomeViewStateFromSettings({
            serverSelectionGroups: [{
                id: 'homes',
                name: 'Homes',
                serverIds: ['home-a', 'srv_home_a_marker_1', '   ', 'srv_future_home_1'],
            }],
            serverSelectionActiveTargetKind: 'server',
            serverSelectionActiveTargetId: 'srv_future_home_1',
        });

        expect(migrated).toEqual({
            version: 1,
            groups: [{
                id: 'homes',
                name: 'Homes',
                serverIds: ['srv_home_a_marker_1', 'srv_future_home_1'],
                presentation: 'grouped',
            }],
            activeTargetKind: 'server',
            activeTargetId: 'srv_future_home_1',
        });
    });

    it('preserves an unadopted Home scope id through load, save and later adoption', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewStateInitialized: true,
            homeViewState: {
                version: 1,
                groups: [{
                    id: 'homes',
                    name: 'Homes',
                    serverIds: ['srv_home_a_marker_1', 'srv_late_home_1'],
                    presentation: 'grouped',
                }],
                activeTargetKind: 'group',
                activeTargetId: 'homes',
            },
        });

        const loaded = profiles.loadHomeViewState();
        expect(loaded).toMatchObject({
            groups: [{ id: 'homes', serverIds: ['srv_home_a_marker_1', 'srv_late_home_1'] }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });
        expect(readPersistedBlob(storage).homeViewState).toEqual(loaded);

        // The Home is adopted after the view referencing it was already stored.
        const late = await profiles.upsertServerProfile({ serverUrl: 'https://late-home.example.test', source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(late.serverUrl, 'srv_late_home_1');

        expect(profiles.loadHomeViewState()).toMatchObject({
            groups: [{ id: 'homes', serverIds: ['srv_home_a_marker_1', 'srv_late_home_1'] }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });
    });

    it('resolves canonical aliases only on explicit opt-in and rejects ambiguous aliases without changing primary URL intents', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://app.example.test');
        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        const alias = 'https://canonical-home.example.test';
        const first = { id: 'home-a', name: 'Home A', serverUrl: 'https://home-a.example.test',
            canonicalServerUrl: alias, serverIdentityId: 'srv_alias_home_a', source: 'manual' };
        web.store.set(key, JSON.stringify({ servers: { 'home-a': first } }));
        expect(profiles.resolveSavedServerProfileByUrl(alias).kind).toBe('missing');
        expect(profiles.resolveUniqueServerProfileByUrl(`${alias}/`, { includeCanonicalServerUrl: true })?.id).toBe(first.id);
        web.store.set(key, JSON.stringify({ servers: {
            'home-a': first,
            'home-b': { ...first, id: 'home-b', serverUrl: 'https://home-b.example.test', serverIdentityId: 'srv_alias_home_b' },
        } }));
        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.resolveSavedServerProfileByUrl(alias).kind).toBe('missing');
        expect(profiles.resolveSavedServerProfileByUrl(alias, { includeCanonicalServerUrl: true }).kind).toBe('ambiguous');
        expect(profiles.resolveUniqueServerProfileByUrl(alias, { includeCanonicalServerUrl: true })).toBeNull();
        expect(profiles.resolveUniqueServerProfileByUrl(first.serverUrl)?.id).toBe(first.id);
    });

    function seedServerState(scope: string, state: Record<string, unknown>): MMKV {
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify(state));
        return storage;
    }

    type PersistedTestGroup = {
        id?: string;
        name?: string;
        serverIds?: readonly string[];
        presentation?: string;
    };

    type PersistedTestBlob = {
        activeServerId?: string;
        servers?: Record<string, { id?: string }>;
        accountServiceEndpoint?: { url?: string; source?: string } | null;
        homeViewStateInitialized?: boolean;
        homeViewState?: {
            version?: number;
            groups?: readonly PersistedTestGroup[];
            activeTargetKind?: string | null;
            activeTargetId?: string | null;
        } | null;
    };

    function readPersistedBlob(storage: MMKV): PersistedTestBlob {
        const parsed: unknown = JSON.parse(storage.getString('server-state-v1') ?? '{}');
        return (parsed && typeof parsed === 'object' ? parsed : {}) as PersistedTestBlob;
    }

    it('does not treat a newly constructed source-only profile as completed bootstrap truth', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();

        expect(profiles.findPersonalHomeBootstrapCompletedProfile([{
            id: 'personal-home',
            name: 'Personal Home',
            serverUrl: 'http://127.0.0.1:3005',
            serverIdentityId: 'srv_personal_home_1',
            source: 'desktop-personal-home',
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: 1,
        }])).toBeNull();
    });

    it('adopts the verified identity and completion scalar in one profile-owner mutation', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const emissions: Array<readonly import('./serverProfiles').ServerProfile[]> = [];
        const unsubscribe = profiles.subscribeServerProfiles(() => emissions.push(profiles.listServerProfiles()));

        const completed = await profiles.adoptPersonalHomeProfileAndComplete({
            descriptor: {
                serverUrl: 'http://127.0.0.1:3005',
                canonicalServerUrl: 'http://127.0.0.1:3005',
                homeServerIdentityId: 'srv_personal_home_1',
            },
            source: 'desktop-personal-home',
            preserveUserLabel: true,
        });
        unsubscribe();

        expect(completed).toMatchObject({
            serverIdentityId: 'srv_personal_home_1',
            source: 'desktop-personal-home',
            personalHomeBootstrapCompleted: true,
        });
        expect(emissions).toHaveLength(1);
        expect(emissions[0]?.find(
            (profile) => profile.serverIdentityId === 'srv_personal_home_1',
        )).toMatchObject({ personalHomeBootstrapCompleted: true });
    });

    it('never transfers completed bootstrap across identities that share a URL', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, {
            activeServerId: 'personal-home',
            servers: {
                'personal-home': {
                    id: 'personal-home',
                    name: 'Personal Home',
                    serverUrl: 'http://127.0.0.1:3005',
                    canonicalServerUrl: 'http://127.0.0.1:3005',
                    serverIdentityId: 'srv_personal_home_1',
                    source: 'manual',
                    personalHomeBootstrapCompleted: true,
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
                'different-home': {
                    id: 'different-home',
                    name: 'Different Home',
                    serverUrl: 'http://127.0.0.1:3005',
                    canonicalServerUrl: 'http://127.0.0.1:3005',
                    serverIdentityId: 'srv_different_home_2',
                    source: 'manual',
                    createdAt: 2,
                    updatedAt: 2,
                    lastUsedAt: 2,
                },
            },
        });

        const loaded = profiles.listServerProfiles();
        expect(loaded.find(
            (profile) => profile.serverIdentityId === 'srv_personal_home_1',
        )).toMatchObject({ personalHomeBootstrapCompleted: true });
        expect(loaded.find(
            (profile) => profile.serverIdentityId === 'srv_different_home_2',
        )).not.toHaveProperty('personalHomeBootstrapCompleted');
    });

    function homeAState(): Record<string, unknown> {
        return {
            activeServerId: 'home-a',
            activeServerIdIsExplicit: true,
            servers: {
                'home-a': {
                    id: 'home-a',
                    name: 'Home A',
                    serverUrl: 'https://home-a.example.test',
                    serverIdentityId: 'srv_home_a_marker_1',
                    source: 'manual',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
                'home-b': {
                    id: 'home-b',
                    name: 'Home B',
                    serverUrl: 'https://home-b.example.test',
                    serverIdentityId: 'srv_home_b_marker_1',
                    source: 'manual',
                    createdAt: 2,
                    updatedAt: 2,
                    lastUsedAt: 2,
                },
            },
            accountServiceEndpoint: { url: 'https://accounts.example.test', source: 'user' },
        };
    }

    it('mounts Home selection while a read-only canonicalization is pending without an update loop', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewState: {
                version: 1, groups: [], activeTargetKind: 'server', activeTargetId: 'home-a',
            },
        });
        const original = storage.getString('server-state-v1');
        const hook = await renderHook(() => React.useSyncExternalStore(
            profiles.subscribeHomeViewState, profiles.loadHomeViewState, profiles.loadHomeViewState,
        ));
        expect(hook.getCurrent()).toMatchObject({ activeTargetId: 'srv_home_a_marker_1' });
        const settled = hook.getCurrent();
        await hook.rerender();
        expect(hook.getCurrent()).toBe(settled);
        expect(storage.getString('server-state-v1')).toBe(original);
        await hook.unmount();
    });

    it('retains an initialized v1 group target whose members are not adopted yet', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewStateInitialized: true,
            homeViewState: {
                version: 1,
                groups: [{ id: 'homes', name: 'Homes', serverIds: ['missing-home'] }],
                activeTargetKind: 'group',
                activeTargetId: 'homes',
            },
        });

        const loaded = profiles.loadHomeViewState();
        if (!loaded) throw new Error('expected initialized Home-view state');
        expect(loaded).toEqual({
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['missing-home'], presentation: 'grouped' }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });
        await profiles.saveHomeViewState(loaded);
        expect(readPersistedBlob(storage).homeViewState).toMatchObject({
            groups: [{ id: 'homes', serverIds: ['missing-home'] }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });
    });

    it('drops an initialized v1 group target that no longer names an existing group', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, {
            ...homeAState(),
            homeViewStateInitialized: true,
            homeViewState: {
                version: 1,
                groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_home_a_marker_1'] }],
                activeTargetKind: 'group',
                activeTargetId: 'gone',
            },
        });

        expect(profiles.loadHomeViewState()).toEqual({
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_home_a_marker_1'], presentation: 'grouped' }],
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_a_marker_1',
        });
    });

    it('repairs an initialized corrupt HomeView payload to the focused fallback instead of re-running scoped migration', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewStateInitialized: true,
            homeViewState: { version: 2, groups: 'corrupt', activeTargetKind: 'bogus' },
        });

        const repaired = await profiles.migrateHomeViewStateFromSettings({
            serverSelectionGroups: [{ id: 'stale', name: 'Stale', serverIds: ['home-b'] }],
            serverSelectionActiveTargetKind: 'server',
            serverSelectionActiveTargetId: 'home-b',
        });

        // Normalized focused fallback (focused profile A scope id); the stale scoped
        // B/group values must never be consulted once the initialization marker exists.
        expect(repaired).toEqual({
            version: 1,
            groups: [],
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_a_marker_1',
        });
        const second = await profiles.migrateHomeViewStateFromSettings({
            serverSelectionGroups: [{ id: 'stale-2', name: 'Stale 2', serverIds: ['home-b'] }],
            serverSelectionActiveTargetKind: 'group',
            serverSelectionActiveTargetId: 'stale-2',
        });
        expect(second).toEqual(repaired);

        const persisted = readPersistedBlob(storage);
        expect(persisted.homeViewStateInitialized).toBe(true);
        expect(persisted.homeViewState).toEqual(repaired);
        expect(Object.keys(persisted.servers ?? {})).toEqual(expect.arrayContaining(['home-a', 'home-b']));
        expect(persisted.accountServiceEndpoint).toMatchObject({ url: 'https://accounts.example.test' });
        expect(persisted.activeServerId).toBe('home-a');
    });

    it('keeps preflight adoption read-only while a HomeView marker repair is pending', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewStateInitialized: true,
            homeViewState: { version: 2, groups: 'corrupt', activeTargetKind: 'bogus' },
        });
        const rawBefore = storage.getString('server-state-v1');

        expect(profiles.preflightHomeProfileAdoption({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_preflight_marker_1',
                canonicalServerUrl: 'https://new-marker.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://new-marker.example.test' }],
            },
        })).toEqual({
            canonicalServerUrl: 'https://new-marker.example.test',
            serverIdentityId: 'srv_preflight_marker_1',
            credentialWrite: 'required',
        });
        expect(storage.getString('server-state-v1')).toBe(rawBefore);

        // Ordinary loads expose the canonical projection without rewriting raw state.
        const repaired = profiles.loadHomeViewState();
        expect(repaired).toEqual({
            version: 1,
            groups: [],
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_a_marker_1',
        });
        expect(storage.getString('server-state-v1')).toBe(rawBefore);

        // The next successful explicit mutation owns the pending canonical repair,
        // even when its requested state is already the semantic projection.
        await profiles.saveHomeViewState(repaired!);
        const persisted = readPersistedBlob(storage);
        expect(persisted.homeViewStateInitialized).toBe(true);
        expect(persisted.homeViewState).toMatchObject({ activeTargetId: 'srv_home_a_marker_1' });
    });

    it('preserves a valid pre-marker HomeView without rewriting it until a successful explicit no-op mutation', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const validHomeView = {
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_home_a_marker_1'], presentation: 'grouped' }],
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_a_marker_1',
        } as const;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewState: validHomeView,
        });

        const rawBeforeRead = storage.getString('server-state-v1');
        expect(profiles.loadHomeViewState()).toEqual(validHomeView);
        expect(storage.getString('server-state-v1')).toBe(rawBeforeRead);

        await profiles.saveHomeViewState(validHomeView);

        const persisted = readPersistedBlob(storage);
        expect(persisted.homeViewStateInitialized).toBe(true);
        expect(persisted.homeViewState).toEqual(validHomeView);
        expect(Object.keys(persisted.servers ?? {})).toEqual(expect.arrayContaining(['home-a', 'home-b']));
        expect(persisted.accountServiceEndpoint).toMatchObject({ url: 'https://accounts.example.test' });
    });

    it('keeps a marker-less store with an invalid HomeView payload eligible for one-time scoped migration', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            ...homeAState(),
            homeViewState: { version: 9, groups: [] },
        });

        // Still eligible: a read alone must neither initialize nor write.
        expect(profiles.loadHomeViewState()).toBeNull();

        const migrated = await profiles.migrateHomeViewStateFromSettings({
            serverSelectionGroups: [{ id: 'homes', name: 'Homes', serverIds: ['home-a'] }],
            serverSelectionActiveTargetKind: 'server',
            serverSelectionActiveTargetId: 'home-a',
        });
        expect(migrated).toMatchObject({
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_a_marker_1',
        });

        const persisted = readPersistedBlob(storage);
        expect(persisted.homeViewStateInitialized).toBe(true);
        expect(persisted.homeViewState).toMatchObject({ activeTargetId: 'srv_home_a_marker_1' });
        expect(Object.keys(persisted.servers ?? {})).toEqual(expect.arrayContaining(['home-a', 'home-b']));
    });

    it('rewrites device-global Home selection when a profile acquires its stable identity', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const home = await profiles.upsertServerProfile({ serverUrl: 'https://identity.example.test', source: 'manual' });
        await profiles.saveHomeViewState({
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: [home.id] }],
            activeTargetKind: 'server',
            activeTargetId: home.id,
        });

        await profiles.setServerProfileIdentityForUrl(home.serverUrl, 'srv_home_identity_123');

        expect(profiles.loadHomeViewState()).toMatchObject({
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_home_identity_123'] }],
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_identity_123',
        });
    });

    it('removes a forgotten Home from device-global groups and clears its explicit target', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const first = await profiles.upsertServerProfile({ serverUrl: 'https://first-home.example.test', source: 'manual' });
        const second = await profiles.upsertServerProfile({ serverUrl: 'https://second-home.example.test', source: 'manual' });
        await profiles.saveHomeViewState({
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: [first.id, second.id] }],
            activeTargetKind: 'server',
            activeTargetId: second.id,
        });
        const focusedHomeId = profiles.getActiveServerSnapshot().serverId;

        await profiles.removeServerProfile(second.id);

        expect(profiles.loadHomeViewState()).toMatchObject({
            groups: [{ id: 'homes', name: 'Homes', serverIds: [first.id] }],
            activeTargetKind: 'server',
            activeTargetId: focusedHomeId,
        });
    });

    it('prunes only the explicitly removed Home and keeps other unadopted members', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const first = await profiles.upsertServerProfile({ serverUrl: 'https://kept-home.example.test', source: 'manual' });
        const second = await profiles.upsertServerProfile({ serverUrl: 'https://forgotten-home.example.test', source: 'manual' });
        await profiles.saveHomeViewState({
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: [first.id, second.id, 'srv_not_adopted_yet_1'] }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });

        await profiles.removeServerProfile(second.id);

        expect(profiles.loadHomeViewState()).toMatchObject({
            groups: [{ id: 'homes', name: 'Homes', serverIds: [first.id, 'srv_not_adopted_yet_1'] }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });
    });

    it('keeps virtual All Homes while two Homes remain and falls back when only one remains', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        for (const seeded of profiles.listServerProfiles()) await profiles.removeServerProfile(seeded.id);
        const homes = await Promise.all([
            profiles.upsertServerProfile({ serverUrl: 'https://all-a.example.test' }),
            profiles.upsertServerProfile({ serverUrl: 'https://all-b.example.test' }),
            profiles.upsertServerProfile({ serverUrl: 'https://all-c.example.test' }),
        ]);
        await profiles.saveHomeViewState({
            version: 1,
            groups: [{ id: 'custom', name: 'Custom', serverIds: homes.map((home) => home.id) }],
            activeTargetKind: 'group',
            activeTargetId: ALL_HOMES_SELECTION_TARGET_ID,
        });

        await profiles.removeServerProfile(homes[2]!.id);
        expect(profiles.loadHomeViewState()).toMatchObject({
            groups: [{ id: 'custom', name: 'Custom', serverIds: homes.slice(0, 2).map((home) => home.id) }],
            activeTargetKind: 'group',
            activeTargetId: ALL_HOMES_SELECTION_TARGET_ID,
        });

        await profiles.removeServerProfile(homes[1]!.id);
        expect(profiles.loadHomeViewState()).toMatchObject({
            groups: [{ id: 'custom', name: 'Custom', serverIds: [homes[0]!.id] }],
            activeTargetKind: 'server',
            activeTargetId: homes[0]!.id,
        });
    });

    it('keeps Account Service endpoint separate and adopts strict Home descriptors without focus changes', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const existing = await profiles.upsertServerProfile({ serverUrl: 'https://already-selected.example.test' });
        await profiles.setActiveServerId(existing.id);
        const initial = profiles.getActiveServerSnapshot();
        await profiles.setAccountServiceEndpoint({ url: 'https://accounts.example.test', source: 'user' });
        expect(profiles.getAccountServiceEndpointSnapshot()?.url).toBe('https://accounts.example.test');
        const adopted = await profiles.adoptHomeProfile({
            source: 'account-directory',
            preserveUserLabel: true,
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_home_identity_123',
                canonicalServerUrl: 'https://home.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
            },
        });
        expect(adopted.serverIdentityId).toBe('srv_home_identity_123');
        expect(profiles.getAccountServiceEndpointSnapshot()?.url).toBe('https://accounts.example.test');
        expect(profiles.getActiveServerSnapshot().serverId).toBe(initial.serverId);
    });

    it('keeps a stable empty Account service until a source-build user selects one', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();

        expect(profiles.getAccountServiceEndpointSnapshot()).toBeNull();
        const fallback = profiles.resolveSelectedAccountServiceEndpoint();
        expect(fallback).toEqual({
            url: '',
            source: 'default',
        });
        // Referential stability is load-bearing: unauthenticated entry reads this through
        // `useSyncExternalStore`, which re-renders forever on a fresh object per call.
        expect(profiles.resolveSelectedAccountServiceEndpoint()).toBe(fallback);

        await profiles.setAccountServiceEndpoint({ url: 'https://accounts.example.test', source: 'user' });
        expect(profiles.resolveSelectedAccountServiceEndpoint()).toMatchObject({
            url: 'https://accounts.example.test',
            source: 'user',
        });
    });

    it('normalizes Account Service endpoint identity consistently for writes and persisted reads', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });

        const invalidUrls = [
            'https://user:pass@accounts.example.test',
            'https://accounts.example.test?tenant=other',
            'https://accounts.example.test#other',
        ];
        for (const url of invalidUrls) {
            expect(() => profiles.setAccountServiceEndpoint({ url, source: 'user' })).toThrow(
                'Invalid Account Service endpoint',
            );

            storage.set('server-state-v1', JSON.stringify({
                servers: {},
                accountServiceEndpoint: { url, source: 'user' },
            }));
            expect(profiles.getAccountServiceEndpointSnapshot()).toBeNull();
        }

        await profiles.setAccountServiceEndpoint({
            url: 'https://accounts.example.test/base///',
            source: 'user',
        });
        expect(profiles.getAccountServiceEndpointSnapshot()).toEqual({
            url: 'https://accounts.example.test/base',
            source: 'user',
        });

        storage.set('server-state-v1', JSON.stringify({
            servers: {},
            accountServiceEndpoint: {
                url: 'https://accounts.example.test/persisted///',
                source: 'default',
            },
        }));
        expect(profiles.getAccountServiceEndpointSnapshot()).toEqual({
            url: 'https://accounts.example.test/persisted',
            source: 'default',
        });
    });

    it('rejects the never-released configured Account Service source on read and write without changing Homes', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, {
            ...homeAState(),
            accountServiceEndpoint: { url: 'https://obsolete.example.test', source: 'configured' },
        });
        const focus = profiles.getActiveServerSnapshot();
        const homes = profiles.listServerProfiles();
        expect(profiles.getAccountServiceEndpointSnapshot()).toBeNull();
        await profiles.setAccountServiceEndpoint({ url: 'https://accounts.example.test', source: 'user' });
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        const before = storage.getString('server-state-v1');
        expect(() => profiles.setAccountServiceEndpoint({
            url: 'https://obsolete.example.test',
            // Simulates an untyped persisted/external caller of the public writer.
            source: 'configured' as never,
        })).toThrow('Invalid Account Service endpoint');
        expect(storage.getString('server-state-v1')).toBe(before);
        expect(profiles.getAccountServiceEndpointSnapshot()).toEqual({ url: 'https://accounts.example.test', source: 'user' });
        expect(profiles.getActiveServerSnapshot()).toEqual(focus);
        expect(profiles.listServerProfiles()).toEqual(homes);
    });

    it('publishes a newly adopted strict Home exactly once with its complete descriptor-backed profile', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const focused = await profiles.upsertServerProfile({
            serverUrl: 'https://focused.example.test',
            name: 'Focused Home',
            source: 'manual',
        });
        await profiles.setActiveServerId(focused.id, { scope: 'device' });
        await profiles.saveHomeViewState({
            version: 1,
            groups: [{ id: 'homes', name: 'Homes', serverIds: [focused.id] }],
            activeTargetKind: 'group',
            activeTargetId: 'homes',
        });
        const focusBefore = profiles.getActiveServerSnapshot();
        const homeViewBefore = profiles.loadHomeViewState();
        const publications: Array<{
            generation: number;
            adopted: ReturnType<typeof profiles.getServerProfileById>;
            focus: ReturnType<typeof profiles.getActiveServerSnapshot>;
            homeView: ReturnType<typeof profiles.loadHomeViewState>;
        }> = [];
        const activePublications: ReturnType<typeof profiles.getActiveServerSnapshot>[] = [];
        const homeViewPublications: ReturnType<typeof profiles.loadHomeViewState>[] = [];
        let adoptedId = '';
        const unsubscribers = [
            profiles.subscribeServerProfiles((generation) => {
                const adopted = profiles.listServerProfiles().find(
                    (profile) => profile.serverIdentityId === 'srv_atomic_adoption_1'
                        || profile.serverUrl === 'https://atomic.example.test',
                ) ?? null;
                adoptedId = adopted?.id ?? adoptedId;
                publications.push({
                    generation,
                    adopted,
                    focus: profiles.getActiveServerSnapshot(),
                    homeView: profiles.loadHomeViewState(),
                });
            }),
            profiles.subscribeActiveServer((snapshot) => activePublications.push(snapshot)),
            profiles.subscribeHomeViewState(() => {
                homeViewPublications.push(profiles.loadHomeViewState());
            }),
        ];

        const adopted = await profiles.adoptHomeProfile({
            source: 'account-directory',
            preserveUserLabel: true,
            suggestedName: 'Atomic Home',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_atomic_adoption_1',
                canonicalServerUrl: 'https://atomic.example.test',
                revision: 12,
                endpoints: [
                    {
                        kind: 'iroh',
                        endpointId: 'a'.repeat(64),
                        relayUrls: ['https://relay.atomic.example.test'],
                        directAddresses: ['192.0.2.12:443'],
                    },
                    { kind: 'https', url: 'https://public.atomic.example.test' },
                ],
            },
        });
        for (const unsubscribe of unsubscribers) unsubscribe();

        expect(adoptedId).toBe(adopted.id);
        expect(publications).toHaveLength(1);
        expect(publications[0]?.adopted).toMatchObject({
            id: adopted.id,
            name: 'Atomic Home',
            serverUrl: 'https://atomic.example.test',
            canonicalServerUrl: 'https://atomic.example.test',
            publicServerUrl: 'https://public.atomic.example.test',
            serverIdentityId: 'srv_atomic_adoption_1',
            source: 'account-directory',
            homeConnectionDescriptor: {
                revision: 12,
                endpoints: expect.arrayContaining([{ kind: 'iroh',
                endpointId: 'a'.repeat(64),
                relayUrls: ['https://relay.atomic.example.test'],
                directAddresses: ['192.0.2.12:443'],
            }]),
            },
        });
        expect(publications[0]?.adopted?.createdAt).toBeGreaterThan(0);
        expect(publications[0]?.adopted?.updatedAt).toBeGreaterThan(0);
        expect(publications[0]?.focus).toMatchObject({
            serverId: focusBefore.serverId,
            serverUrl: focusBefore.serverUrl,
            isSelectionExplicit: focusBefore.isSelectionExplicit,
        });
        expect(publications[0]?.homeView).toEqual(homeViewBefore);
        expect(activePublications).toHaveLength(0);
        expect(homeViewPublications).toHaveLength(0);
        expect(profiles.getActiveServerSnapshot()).toBe(focusBefore);
        expect(profiles.loadHomeViewState()).toEqual(homeViewBefore);
    });

    it('discards an Account Service endpoint with a malformed present identity while tolerating absence and future fields', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            servers: {},
            accountServiceEndpoint: {
                url: 'https://accounts-invalid.example.test',
                serverIdentityId: 'not-a-server-identity',
                source: 'user',
            },
        }));
        expect(profiles.getAccountServiceEndpointSnapshot()).toBeNull();

        storage.set('server-state-v1', JSON.stringify({
            servers: {},
            accountServiceEndpoint: {
                url: 'https://accounts-valid.example.test',
                source: 'user',
                futurePresentationHint: 'ignored',
            },
        }));
        expect(profiles.getAccountServiceEndpointSnapshot()).toEqual({
            url: 'https://accounts-valid.example.test',
            source: 'user',
        });
    });

    it('records the requested Personal Home source when adopting an existing URL profile', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const existing = await profiles.upsertServerProfile({
            serverUrl: 'http://127.0.0.1:43123',
            source: 'preconfigured',
        });

        const adopted = await profiles.adoptHomeProfile({
            source: 'desktop-personal-home',
            preserveUserLabel: true,
            descriptor: {
                serverUrl: existing.serverUrl,
                canonicalServerUrl: existing.serverUrl,
                homeServerIdentityId: 'personal-home-identity-1',
            },
        });

        expect(adopted.id).toBe(existing.id);
        expect(adopted.source).toBe('desktop-personal-home');
        expect(profiles.getServerProfileById(existing.id)?.source).toBe('desktop-personal-home');
    });

    it('migrates legacy Personal Home provenance to identity-bound completion and lets later adoption update provenance', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = seedServerState(scope, {
            activeServerId: 'personal-home',
            servers: {
                'personal-home': {
                    id: 'personal-home',
                    name: 'Personal Home',
                    serverUrl: 'http://127.0.0.1:43123',
                    serverIdentityId: 'srv_personal_home_sticky_source',
                    source: 'desktop-personal-home',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
            },
        });

        const rawBeforeRead = storage.getString('server-state-v1');
        const migrated = profiles.listServerProfiles();
        expect(migrated).toContainEqual(expect.objectContaining({
            id: 'personal-home',
            source: 'desktop-personal-home',
            serverIdentityId: 'srv_personal_home_sticky_source',
            personalHomeBootstrapCompleted: true,
        }));
        expect(storage.getString('server-state-v1')).toBe(rawBeforeRead);
        await profiles.setServerProfileIdentityForUrl(
            migrated[0]!.serverUrl,
            migrated[0]!.serverIdentityId,
        );
        expect(readPersistedBlob(storage).servers?.['personal-home']).toMatchObject({
            personalHomeBootstrapCompleted: true,
        });
        const persistedAfterMigration = storage.getString('server-state-v1');
        profiles.listServerProfiles();
        expect(storage.getString('server-state-v1')).toBe(persistedAfterMigration);

        const readopted = await profiles.adoptHomeProfile({
            source: 'qr',
            preserveUserLabel: true,
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_personal_home_sticky_source',
                canonicalServerUrl: 'http://127.0.0.1:43123',
                revision: 2,
                endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43123' }],
            },
        });
        const upserted = await profiles.upsertServerProfile({
            serverUrl: 'http://127.0.0.1:43123',
            source: 'manual',
        });
        const directoryReadopted = await profiles.adoptHomeProfile({
            source: 'account-directory',
            preserveUserLabel: true,
            descriptor: {
                v: 1,
                canonicalServerUrl: 'http://127.0.0.1:43123',
                homeServerIdentityId: 'srv_personal_home_sticky_source',
                revision: 3,
                endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43123' }],
            },
        });

        expect(readopted.source).toBe('qr');
        expect(readopted.personalHomeBootstrapCompleted).toBe(true);
        expect(upserted.source).toBe('manual');
        expect(upserted.personalHomeBootstrapCompleted).toBe(true);
        expect(directoryReadopted.source).toBe('account-directory');
        expect(directoryReadopted.personalHomeBootstrapCompleted).toBe(true);
    });

    it('adopts completion only for the exact Home identity and never transfers it across a URL collision', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const personalHome = await profiles.adoptPersonalHomeProfileAndComplete({
            source: 'desktop-personal-home',
            preserveUserLabel: true,
            descriptor: {
                serverUrl: 'http://127.0.0.1:43123',
                canonicalServerUrl: 'http://127.0.0.1:43123',
                homeServerIdentityId: 'srv_personal_home_identity_a',
            },
        });
        expect(personalHome.personalHomeBootstrapCompleted).toBe(true);

        const secondHome = await profiles.adoptHomeProfile({
            source: 'qr',
            preserveUserLabel: true,
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_personal_home_identity_b',
                canonicalServerUrl: 'http://127.0.0.1:43123',
                revision: 2,
                endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43123' }],
            },
        });
        expect(secondHome.id).not.toBe(personalHome.id);
        expect(secondHome.personalHomeBootstrapCompleted).toBeUndefined();
        expect(profiles.getServerProfileById(personalHome.id)?.personalHomeBootstrapCompleted).toBe(true);

        await profiles.removeServerProfile(personalHome.id);
        expect(profiles.getServerProfileById(personalHome.id)).toBeNull();
        expect(profiles.getServerProfileById(secondHome.id)?.serverIdentityId).toBe('srv_personal_home_identity_b');
        expect(profiles.listServerProfiles().some((profile) => profile.personalHomeBootstrapCompleted === true)).toBe(false);
    });

    it('fails closed when persisted completion facts name more than one Home identity', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, {
            servers: {
                one: {
                    id: 'one', name: 'One', serverUrl: 'http://127.0.0.1:43123',
                    serverIdentityId: 'srv_completed_one', personalHomeBootstrapCompleted: true,
                    createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                },
                two: {
                    id: 'two', name: 'Two', serverUrl: 'http://127.0.0.1:43124',
                    serverIdentityId: 'srv_completed_two', personalHomeBootstrapCompleted: true,
                    createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                },
            },
        });

        expect(profiles.findPersonalHomeBootstrapCompletedProfile(profiles.listServerProfiles())).toBeNull();
    });

    it('makes an adopted local Home the implicit default only while no explicit selection exists', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('null');
        const preconfigured = await profiles.upsertServerProfile({
            serverUrl: 'https://preconfigured.example.test',
            source: 'preconfigured',
        });
        const personalHome = await profiles.upsertServerProfile({
            serverUrl: 'http://127.0.0.1:43123',
            source: 'desktop-personal-home',
        });

        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: preconfigured.id,
            isSelectionExplicit: false,
        });
        expect(await profiles.activateServerProfileIfSelectionImplicit(personalHome.id)).toBe(true);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: personalHome.id,
            isSelectionExplicit: false,
        });

        await profiles.setActiveServerId(preconfigured.id, { scope: 'device' });
        expect(await profiles.activateServerProfileIfSelectionImplicit(personalHome.id)).toBe(false);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: preconfigured.id,
            isSelectionExplicit: true,
        });
    });

    it('never replaces an explicit tab selection when activating an adopted local Home', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('null');
        const tabHome = await profiles.upsertServerProfile({
            serverUrl: 'https://tab-home.example.test',
            source: 'manual',
        });
        const personalHome = await profiles.upsertServerProfile({
            serverUrl: 'http://127.0.0.1:43123',
            source: 'desktop-personal-home',
        });
        await profiles.setActiveServerId(tabHome.id, { scope: 'tab' });

        expect(await profiles.activateServerProfileIfSelectionImplicit(personalHome.id)).toBe(false);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: tabHome.id,
            isSelectionExplicit: true,
        });
    });

    it('ignores obsolete scalar transport authority when reading and merging persisted profiles', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const descriptor = {
            v: 1, homeServerIdentityId: 'srv_exact_owner_1',
            canonicalServerUrl: 'https://exact-owner.example.test', revision: 2,
            endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
        };
        seedServerState(scope, {
            activeServerId: 'exact',
            servers: {
                exact: { id: 'exact', name: 'Exact', serverUrl: descriptor.canonicalServerUrl,
                    serverIdentityId: descriptor.homeServerIdentityId, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                    homeConnectionDescriptor: descriptor, connectionDescriptorRevision: 500,
                    irohEndpoint: { endpointId: 'b'.repeat(64) } },
                obsolete: { id: 'obsolete', name: 'Obsolete', serverUrl: descriptor.canonicalServerUrl,
                    serverIdentityId: descriptor.homeServerIdentityId, createdAt: 2, updatedAt: 2, lastUsedAt: 2,
                    connectionDescriptorRevision: 999, irohEndpoint: { endpointId: 'c'.repeat(64) } },
            },
        });
        expect(profiles.getServerProfileById('exact')?.homeConnectionDescriptor).toEqual(descriptor);
        expect(profiles.getActiveServerSnapshot().connectionDescriptorRevision).toBe(2);
        const result = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: descriptor.canonicalServerUrl,
            observedServerIdentityId: descriptor.homeServerIdentityId,
            descriptor: { ...descriptor, v: 1, revision: 3, endpoints: [{ kind: 'https', url: descriptor.canonicalServerUrl }] },
        });
        expect(result.kind).toBe('applied');
        expect(profiles.getActiveServerSnapshot().connectionDescriptorRevision).toBe(3);
        const disk = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        expect(disk.getString('server-state-v1')).toContain('connectionDescriptorRevision');

        await profiles.saveHomeViewState({ version: 1, groups: [], activeTargetKind: 'server', activeTargetId: 'exact' });
        const persisted = disk.getString('server-state-v1')!;
        expect(persisted).not.toContain('connectionDescriptorRevision');
        expect(persisted).not.toContain('irohEndpoint');
    });

    it('preserves the Iroh endpoint sub-descriptor and revision through adoption and restart', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const irohDescriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_home_iroh_1',
            canonicalServerUrl: 'https://iroh.example.test',
            revision: 7,
            endpoints: [
                { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['192.0.2.10:443'] },
            ],
        };
        const adopted = await profiles.adoptHomeProfile({ source: 'qr', descriptor: irohDescriptor });
        const stored = profiles.getServerProfileById(adopted.id);
        expect(stored?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh',
            endpointId: 'a'.repeat(64),
            relayUrls: ['https://relay.example.test'],
            directAddresses: ['192.0.2.10:443'],
        });
        expect(stored?.homeConnectionDescriptor?.revision).toBe(7);
        // The canonical URL is the stable identity: adoption never substitutes an
        // Iroh transport detail (endpoint id, relay, or loopback origin) for it.
        expect(stored?.serverUrl).toBe('https://iroh.example.test');
        expect(stored?.canonicalServerUrl).toBe('https://iroh.example.test');

        // A newer descriptor revision updates transport hints and revision in place.
        await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                ...irohDescriptor,
                revision: 8,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64), directAddresses: ['192.0.2.11:443'] }],
            },
        });
        const updated = profiles.getServerProfileById(adopted.id);
        expect(updated?.homeConnectionDescriptor?.revision).toBe(8);
        expect(updated?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh', endpointId: 'a'.repeat(64), directAddresses: ['192.0.2.11:443'] });
        expect(updated?.serverUrl).toBe('https://iroh.example.test');

        // A descriptor without an Iroh endpoint clears the stale transport identity.
        await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_home_iroh_1',
                canonicalServerUrl: 'https://iroh.example.test',
                revision: 9,
                endpoints: [{ kind: 'https', url: 'https://iroh.example.test' }],
            },
        });
        const cleared = profiles.getServerProfileById(adopted.id);
        expect(cleared?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toBeUndefined();
        expect(cleared?.homeConnectionDescriptor?.revision).toBe(9);
    });

    it.each([
        { carrier: 'https' as const, runtimeOrigin: 'https://restarted.example.test', sameTarget: true },
        { carrier: 'iroh' as const, runtimeOrigin: 'http://127.0.0.1:4123', sameTarget: false },
    ])('keeps the focused Home over $carrier when only its direct Iroh addresses change: $sameTarget', async ({ carrier, runtimeOrigin, sameTarget }) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const canonicalServerUrl = 'https://restarted.example.test';
        const descriptorAt = (revision: number, directAddress: string) => ({
            v: 1 as const, homeServerIdentityId: 'srv_restarted_1', canonicalServerUrl, revision,
            endpoints: [{ kind: 'https' as const, url: canonicalServerUrl },
                { kind: 'iroh' as const, endpointId: 'a'.repeat(64), directAddresses: [directAddress] }],
        });
        await profiles.adoptHomeProfile({ source: 'qr', descriptor: descriptorAt(1, '192.0.2.10:41000') });
        profiles.publishActiveServerRuntimeOrigin({ target: profiles.captureActiveServerRuntimeTarget(), leaseId: 'lease', runtimeOrigin, carrier });
        const before = profiles.getActiveServerSnapshot();
        expect(before).toMatchObject({ carrier, runtimeOrigin });

        await profiles.reconcileServerProfileHomeConnectionDescriptor({ serverUrl: canonicalServerUrl,
            observedServerIdentityId: 'srv_restarted_1', descriptor: descriptorAt(2, '192.0.2.10:42000') });

        const after = profiles.getActiveServerSnapshot();
        expect(after.connectionDescriptorRevision).toBe(2);
        expect(after.generation === before.generation).toBe(sameTarget);
        expect(after.runtimeOrigin === runtimeOrigin).toBe(sameTarget);
    });

    it('preserves the adopted Iroh endpoint and revision when a profile is upserted again', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const adopted = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_upsert_iroh_1',
                canonicalServerUrl: 'https://upsert.example.test',
                revision: 5,
                endpoints: [{ kind: 'iroh', endpointId: 'e'.repeat(64), relayUrls: ['https://relay.example.test'] }],
            },
        });

        await profiles.upsertServerProfile({ serverUrl: adopted.serverUrl, source: 'manual' });

        const stored = profiles.getServerProfileById(adopted.id);
        expect(stored?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh', endpointId: 'e'.repeat(64), relayUrls: ['https://relay.example.test'] });
        expect(stored?.homeConnectionDescriptor?.revision).toBe(5);
    });

    it('never lets a stale descriptor revision replace newer profile and transport facts', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const irohDescriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_home_stale_1',
            canonicalServerUrl: 'https://stale.example.test',
            revision: 9,
            endpoints: [
                { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['192.0.2.10:443'] },
                { kind: 'https' as const, url: 'https://public-current.example.test' },
            ],
        };
        const adopted = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: irohDescriptor,
            suggestedName: 'Trusted Home',
        });

        // An older descriptor without an Iroh endpoint is not authoritative:
        // it can neither clear the newer transport identity nor roll the
        // revision back.
        await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_home_stale_1',
                canonicalServerUrl: 'https://stale-directory.example.test',
                revision: 8,
                endpoints: [{ kind: 'https', url: 'https://public-stale.example.test' }],
            },
            preserveUserLabel: true,
            suggestedName: 'Stale Directory Label',
        });
        const stale = profiles.getServerProfileById(adopted.id);
        expect(stale?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh',
            endpointId: 'a'.repeat(64),
            relayUrls: ['https://relay.example.test'],
            directAddresses: ['192.0.2.10:443'],
        });
        expect(stale?.homeConnectionDescriptor?.revision).toBe(9);
        expect(stale).toMatchObject({
            serverIdentityId: 'srv_home_stale_1',
            serverUrl: 'https://stale.example.test',
            canonicalServerUrl: 'https://stale.example.test',
            publicServerUrl: 'https://public-current.example.test',
            source: 'qr',
            name: 'Trusted Home',
        });

        // The same stale revision also cannot swap in its own older endpoint.
        await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_home_stale_1',
                canonicalServerUrl: 'https://stale.example.test',
                revision: 7,
                endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }],
            },
        });
        const stillNewer = profiles.getServerProfileById(adopted.id);
        expect(stillNewer?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh',
            endpointId: 'a'.repeat(64),
            relayUrls: ['https://relay.example.test'],
            directAddresses: ['192.0.2.10:443'],
        });
        expect(stillNewer?.homeConnectionDescriptor?.revision).toBe(9);
    });

    it('commits unrelated adoption before notifying independent profile observers only', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const existing = await profiles.upsertServerProfile({ serverUrl: 'https://already-selected.example.test' });
        await profiles.setActiveServerId(existing.id);
        const laterProfileObserver = vi.fn();
        const laterActiveObserver = vi.fn();
        const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const unsubscribers = [
            profiles.subscribeServerProfiles(() => {
                throw new Error('profile observer failed');
            }),
            profiles.subscribeServerProfiles(laterProfileObserver),
            profiles.subscribeActiveServer(() => {
                throw new Error('active observer failed');
            }),
            profiles.subscribeActiveServer(laterActiveObserver),
        ];

        try {
            const adopted = await profiles.adoptHomeProfile({
                source: 'qr',
                descriptor: {
                    v: 1,
                    homeServerIdentityId: 'srv_observer_commit_1',
                    canonicalServerUrl: 'https://observer-commit.example.test',
                    revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://observer-commit.example.test' }],
                },
            });

            expect(profiles.getServerProfileById(adopted.id)).toMatchObject({
                serverIdentityId: 'srv_observer_commit_1',
                homeConnectionDescriptor: {
                    revision: 1,
                },
            });
            expect(laterProfileObserver).toHaveBeenCalledOnce();
            expect(laterActiveObserver).not.toHaveBeenCalled();
            expect(reported).toHaveBeenCalledTimes(1);
        } finally {
            for (const unsubscribe of unsubscribers) unsubscribe();
            reported.mockRestore();
        }
    });

    it('reconciles an ordinary trusted feature descriptor through the existing profile owner', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://refresh.example.test',
            name: 'User Label',
            source: 'manual',
        });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_refresh_home_1');
        await profiles.setActiveServerId(created.id, { scope: 'device' });
        await profiles.saveHomeViewState({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: 'srv_refresh_home_1',
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_refresh_home_1'], presentation: 'grouped' }],
        });

        const applied = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: created.serverUrl,
            observedServerIdentityId: 'srv_refresh_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_refresh_home_1',
                canonicalServerUrl: 'https://canonical-refresh.example.test',
                revision: 3,
                endpoints: [
                    {
                        kind: 'iroh',
                        endpointId: 'a'.repeat(64),
                        relayUrls: ['https://relay-refresh.example.test'],
                        directAddresses: ['192.0.2.90:443'],
                    },
                    { kind: 'https', url: 'https://public-refresh.example.test' },
                ],
            },
        });

        expect(applied.kind).toBe('applied');
        expect(profiles.getServerProfileById(created.id)).toMatchObject({
            id: created.id,
            name: 'User Label',
            source: 'manual',
            serverIdentityId: 'srv_refresh_home_1',
            serverUrl: 'https://canonical-refresh.example.test',
            canonicalServerUrl: 'https://canonical-refresh.example.test',
            publicServerUrl: 'https://public-refresh.example.test',
            homeConnectionDescriptor: {
                revision: 3,
                endpoints: expect.arrayContaining([{ kind: 'iroh',
                endpointId: 'a'.repeat(64),
                relayUrls: ['https://relay-refresh.example.test'],
                directAddresses: ['192.0.2.90:443'],
            }]),
            },
        });
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: 'srv_refresh_home_1',
            serverUrl: 'https://canonical-refresh.example.test',
            connectionDescriptorRevision: 3,
        });
        expect(profiles.loadHomeViewState()).toEqual({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: 'srv_refresh_home_1',
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_refresh_home_1'], presentation: 'grouped' }],
        });

        const identical = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://canonical-refresh.example.test',
            observedServerIdentityId: 'srv_refresh_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_refresh_home_1',
                canonicalServerUrl: 'https://canonical-refresh.example.test',
                revision: 3,
                endpoints: [
                    {
                        kind: 'iroh',
                        endpointId: 'a'.repeat(64),
                        relayUrls: ['https://relay-refresh.example.test'],
                        directAddresses: ['192.0.2.90:443'],
                    },
                    { kind: 'https', url: 'https://public-refresh.example.test' },
                ],
            },
        });
        expect(identical.kind).toBe('unchanged');

        const equalConflict = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://canonical-refresh.example.test',
            observedServerIdentityId: 'srv_refresh_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_refresh_home_1',
                canonicalServerUrl: 'https://canonical-refresh.example.test',
                revision: 3,
                endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }],
            },
        });
        expect(equalConflict).toMatchObject({ kind: 'conflict', code: 'equal_revision_conflict' });

        const stale = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://canonical-refresh.example.test',
            observedServerIdentityId: 'srv_refresh_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_refresh_home_1',
                canonicalServerUrl: 'https://stale-refresh.example.test',
                revision: 2,
                endpoints: [{ kind: 'https', url: 'https://stale-public.example.test' }],
            },
        });
        expect(stale.kind).toBe('stale');

        const identityConflict = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://canonical-refresh.example.test',
            observedServerIdentityId: 'srv_refresh_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_other_home_1',
                canonicalServerUrl: 'https://canonical-refresh.example.test',
                revision: 4,
                endpoints: [{ kind: 'https', url: 'https://canonical-refresh.example.test' }],
            },
        });
        expect(identityConflict).toMatchObject({ kind: 'conflict', code: 'identity_mismatch' });
        expect(profiles.getServerProfileById(created.id)?.homeConnectionDescriptor?.revision).toBe(3);

        const endpointRemoved = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://canonical-refresh.example.test',
            observedServerIdentityId: 'srv_refresh_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_refresh_home_1',
                canonicalServerUrl: 'https://canonical-refresh.example.test',
                revision: 4,
                endpoints: [{ kind: 'https', url: 'https://public-refresh.example.test' }],
            },
        });
        expect(endpointRemoved.kind).toBe('applied');
        expect(profiles.getServerProfileById(created.id)).toMatchObject({
            homeConnectionDescriptor: {
                revision: 4,
            },
            publicServerUrl: 'https://public-refresh.example.test',
        });
        expect(profiles.getServerProfileById(created.id)?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toBeUndefined();
    });

    it('keeps privacy-reduced public descriptor observations from advancing an established private descriptor generation', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_public_observation_1',
                canonicalServerUrl: 'https://public-observation.example.test',
                revision: 4,
                endpoints: [{
                    kind: 'iroh',
                    endpointId: 'a'.repeat(64),
                    relayUrls: ['https://relay-old.example.test'],
                    directAddresses: ['192.0.2.90:443'],
                }],
            },
        });

        const publicResult = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://public-observation.example.test',
            observedServerIdentityId: 'srv_public_observation_1',
            observation: 'public',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_public_observation_1',
                canonicalServerUrl: 'https://public-observation.example.test',
                revision: 5,
                endpoints: [{
                    kind: 'iroh',
                    endpointId: 'a'.repeat(64),
                    relayUrls: ['https://relay-public.example.test'],
                }],
            },
        });

        expect(publicResult.kind).toBe('unchanged');
        expect(profiles.getServerProfileById('srv_public_observation_1')).toMatchObject({
            homeConnectionDescriptor: {
                revision: 4,
                endpoints: expect.arrayContaining([{ kind: 'iroh',
                endpointId: 'a'.repeat(64),
                relayUrls: ['https://relay-old.example.test'],
                directAddresses: ['192.0.2.90:443'],
            }]),
            },
        });

        const authenticatedResult = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://public-observation.example.test',
            observedServerIdentityId: 'srv_public_observation_1',
            observation: 'exact',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_public_observation_1',
                canonicalServerUrl: 'https://public-observation.example.test',
                revision: 5,
                endpoints: [{
                    kind: 'iroh',
                    endpointId: 'a'.repeat(64),
                    relayUrls: ['https://relay-authenticated.example.test'],
                    directAddresses: ['192.0.2.91:443'],
                }],
            },
        });

        expect(authenticatedResult.kind).toBe('applied');
        expect(profiles.getServerProfileById('srv_public_observation_1')).toMatchObject({
            homeConnectionDescriptor: {
                revision: 5,
                endpoints: expect.arrayContaining([{ kind: 'iroh',
                endpointId: 'a'.repeat(64),
                relayUrls: ['https://relay-authenticated.example.test'],
                directAddresses: ['192.0.2.91:443'],
            }]),
            },
        });
    });

    it('preserves legacy profile metadata when learning identity and replaces a malformed persisted descriptor', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'persisted-home',
            servers: {
                'persisted-home': {
                    id: 'persisted-home',
                    name: 'User Renamed Home',
                    serverUrl: 'https://persisted.example.test',
                    shareableServerUrl: 'https://share-persisted.example.test',
                    shareableServerUrlValidatedAgainstServerUrl: 'https://persisted.example.test',
                    canonicalServerUrl: 'https://persisted.example.test',
                    publicServerUrl: 'https://public-persisted.example.test',
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_persisted_home_1',
                        canonicalServerUrl: 'https://persisted.example.test',
                        revision: 8,
                        endpoints: [{ kind: 'iroh', endpointId: 'malformed' }],
                    },
                    legacyServerIds: ['legacy-persisted-home'],
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 2,
                    source: 'future-source',
                },
            },
        }));

        await profiles.setServerProfileIdentityForUrl('https://persisted.example.test', 'srv_persisted_home_1');
        expect(profiles.getServerProfileById('srv_persisted_home_1')).toMatchObject({
            id: 'persisted-home',
            name: 'User Renamed Home',
            shareableServerUrl: 'https://share-persisted.example.test',
            shareableServerUrlValidatedAgainstServerUrl: 'https://persisted.example.test',
            canonicalServerUrl: 'https://persisted.example.test',
            publicServerUrl: 'https://public-persisted.example.test',
            legacyServerIds: ['legacy-persisted-home'],
            createdAt: 1,
            lastUsedAt: 2,
            source: 'legacy',
            legacySource: 'future-source',
        });
        expect(profiles.getServerProfileById('srv_persisted_home_1')?.homeConnectionDescriptor).toBeUndefined();

        const repaired = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://persisted.example.test',
            observedServerIdentityId: 'srv_persisted_home_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_persisted_home_1',
                canonicalServerUrl: 'https://persisted.example.test',
                revision: 9,
                endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
            },
        });
        expect(repaired.kind).toBe('applied');
        expect(profiles.getServerProfileById('srv_persisted_home_1')).toMatchObject({
            homeConnectionDescriptor: {
                revision: 9,
                endpoints: expect.arrayContaining([{ kind: 'iroh', endpointId: 'b'.repeat(64) }]),
            },
        });
    });

    it('preserves Iroh transport facts through ordinary revision-less profile updates', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const adopted = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_home_manual_update_1',
                canonicalServerUrl: 'https://manual-update.example.test',
                revision: 4,
                endpoints: [{ kind: 'iroh', endpointId: 'd'.repeat(64), relayUrls: ['https://relay.example.test'] }],
            },
        });

        // An ordinary/legacy update carries no descriptor revision, so it has
        // no authority over transport facts; removal requires an authoritative
        // newer descriptor.
        const updated = await profiles.adoptHomeProfile({
            source: 'desktop-personal-home',
            preserveUserLabel: true,
            descriptor: {
                serverUrl: adopted.serverUrl,
                canonicalServerUrl: adopted.serverUrl,
                homeServerIdentityId: 'srv_home_manual_update_1',
                publicServerUrl: 'https://unpublished-ingress.example.test',
            },
        });
        expect(updated.id).toBe(adopted.id);
        expect(updated.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh', endpointId: 'd'.repeat(64), relayUrls: ['https://relay.example.test'] });
        expect(updated.homeConnectionDescriptor?.revision).toBe(4);
        expect(updated.publicServerUrl).toBeNull();
        expect(profiles.getServerProfileById(adopted.id)?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh',
            endpointId: 'd'.repeat(64),
            relayUrls: ['https://relay.example.test'],
        });
        await expect(profiles.adoptHomeProfile({
            source: 'manual',
            descriptor: {
                serverUrl: 'https://unpublished-canonical.example.test',
                homeServerIdentityId: 'srv_home_manual_update_1',
            },
        })).rejects.toThrow('Exact Home descriptor is required');
        expect(profiles.getServerProfileById(adopted.id)?.serverUrl).toBe(adopted.serverUrl);
    });

    it('rejects malformed exact descriptors from manual sources through the canonical parser', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        await expect(profiles.adoptHomeProfile({
            source: 'manual',
            descriptor: {
                serverUrl: 'https://manual-endpoint.example.test',
                canonicalServerUrl: 'https://manual-endpoint.example.test',
                homeServerIdentityId: 'srv_home_manual_endpoint_1',
                // Runtime endpoint shape is malformed: it must never enter the
                // profile through a non-strict adoption path.
                endpoints: [{ kind: 'iroh', endpointId: 'not-an-endpoint-id' }],
                revision: 3,
            } as never,
        })).rejects.toThrow('Invalid Home connection descriptor');
    });

    it('keeps the Iroh endpoint and revision when equivalent profiles merge', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'merge-home',
            servers: {
                'merge-home': {
                    id: 'merge-home',
                    name: 'Named',
                    serverUrl: 'https://merge.example.test',
                    serverIdentityId: 'srv_merge_identity_1',
                    source: 'qr',
                    createdAt: 10,
                    updatedAt: 10,
                    lastUsedAt: 10,
                },
                'merge-copy': {
                    id: 'merge-copy',
                    name: 'Copy',
                    serverUrl: 'https://merge.example.test',
                    serverIdentityId: 'srv_merge_identity_1',
                    source: 'manual',
                    createdAt: 5,
                    updatedAt: 5,
                    lastUsedAt: 5,
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_merge_identity_1',
                        canonicalServerUrl: 'https://merge.example.test',
                        revision: 12,
                        endpoints: [{ kind: 'iroh',
                        endpointId: 'd'.repeat(64),
                        relayUrls: ['https://relay.example.test'],
                        directAddresses: ['192.0.2.61:443'],
                    }],
                    },
                },
            },
        }));

        const merged = profiles.getServerProfileById('merge-home');
        expect(merged).toBeTruthy();
        expect(merged?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh',
            endpointId: 'd'.repeat(64),
            relayUrls: ['https://relay.example.test'],
            directAddresses: ['192.0.2.61:443'],
        });
        expect(merged?.homeConnectionDescriptor?.revision).toBe(12);
    });

    it('adopts the highest-revision transport facts atomically when equivalent profiles merge', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'merge-newer',
            servers: {
                'merge-newer': {
                    id: 'merge-newer',
                    name: 'Newer',
                    serverUrl: 'https://merge-coherence.example.test',
                    serverIdentityId: 'srv_merge_coherence_1',
                    source: 'qr',
                    createdAt: 10,
                    updatedAt: 10,
                    lastUsedAt: 10,
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_merge_coherence_1',
                        canonicalServerUrl: 'https://merge-coherence.example.test',
                        revision: 9,
                        endpoints: [{ kind: 'https', url: 'https://merge-coherence.example.test' }],
                    },
                },
                'merge-stale-copy': {
                    id: 'merge-stale-copy',
                    name: 'Stale copy',
                    serverUrl: 'https://merge-coherence.example.test',
                    serverIdentityId: 'srv_merge_coherence_1',
                    source: 'qr',
                    createdAt: 5,
                    updatedAt: 5,
                    lastUsedAt: 5,
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_merge_coherence_1',
                        canonicalServerUrl: 'https://merge-coherence.example.test',
                        revision: 5,
                        endpoints: [{ kind: 'iroh', endpointId: 'e'.repeat(64), directAddresses: ['192.0.2.70:443'] }],
                    },
                },
            },
        }));

        const merged = profiles.getServerProfileById('merge-newer');
        expect(merged).toBeTruthy();
        // Revision 9's descriptor generation removed the Iroh endpoint: the
        // stale endpoint from the revision-5 copy must not be resurrected and
        // endpoint/revision pairs must never splice across generations.
        expect(merged?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toBeUndefined();
        expect(merged?.homeConnectionDescriptor?.revision).toBe(9);
    });

    it('keeps canonical and ingress projections with the selected exact descriptor during identity dedupe', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const oldDescriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_merge_destination_1',
            canonicalServerUrl: 'https://old-home.example.test',
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: 'https://old-ingress.example.test' }],
        };
        const currentDescriptor = {
            ...oldDescriptor,
            canonicalServerUrl: 'https://current-home.example.test',
            revision: 2,
            endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
        };
        const profile = (id: string, descriptor: typeof oldDescriptor | typeof currentDescriptor) => ({
            id, name: id, serverUrl: descriptor.canonicalServerUrl,
            canonicalServerUrl: descriptor.canonicalServerUrl,
            publicServerUrl: descriptor.endpoints.find((endpoint) => endpoint.kind === 'https')?.url ?? null,
            serverIdentityId: descriptor.homeServerIdentityId,
            homeConnectionDescriptor: descriptor,
            createdAt: 1, updatedAt: 1, lastUsedAt: 1,
        });
        seedServerState(scope, {
            activeServerId: 'preferred-old',
            servers: {
                'preferred-old': profile('preferred-old', oldDescriptor),
                'current': profile('current', currentDescriptor),
            },
        });
        expect(profiles.getServerProfileById('preferred-old')).toMatchObject({
            serverUrl: currentDescriptor.canonicalServerUrl,
            canonicalServerUrl: currentDescriptor.canonicalServerUrl,
            publicServerUrl: null,
            homeConnectionDescriptor: currentDescriptor,
        });
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(currentDescriptor.canonicalServerUrl);
    });

    it('returns only the exact retained server-published descriptor for shareable flows', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        // An Iroh-capable loopback Personal Home with no public ingress: the descriptor
        // must carry Iroh without advertising its loopback canonical URL as HTTPS ingress.
        const personalHome = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_personal_home_qr_1',
                canonicalServerUrl: 'http://127.0.0.1:43110',
                revision: 7,
                endpoints: [
                    { kind: 'iroh', endpointId: 'f'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['[2001:db8::1]:443'] },
                ],
            },
        });
        expect(profiles.buildHomeConnectionDescriptorForProfile(personalHome)).toEqual({
            v: 1,
            homeServerIdentityId: 'srv_personal_home_qr_1',
            canonicalServerUrl: 'http://127.0.0.1:43110',
            revision: 7,
            endpoints: [
                { kind: 'iroh', endpointId: 'f'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['[2001:db8::1]:443'] },
            ],
        });

        // Derived profile scalars cannot change the retained outer descriptor.
        expect(profiles.buildHomeConnectionDescriptorForProfile({
            ...personalHome,
            publicServerUrl: 'https://public.example.test',
        })?.endpoints).toEqual([
            { kind: 'iroh', endpointId: 'f'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['[2001:db8::1]:443'] },
        ]);

        // Non-Iroh Homes keep the current reachable HTTPS behavior.
        const ordinary = await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_ordinary_home_qr_1',
                canonicalServerUrl: 'https://ordinary.example.test',
                revision: 2,
                endpoints: [{ kind: 'https', url: 'https://ordinary.example.test' }],
            },
        });
        expect(profiles.buildHomeConnectionDescriptorForProfile(ordinary)).toEqual({
            v: 1,
            homeServerIdentityId: 'srv_ordinary_home_qr_1',
            canonicalServerUrl: 'https://ordinary.example.test',
            revision: 2,
            endpoints: [{ kind: 'https', url: 'https://ordinary.example.test' }],
        });

        // A Directory descriptor is signed and safe to use for its one enrollment
        // attempt, but remains advisory until the Home authenticates its complete
        // current generation. It must not become a shareable QR/link descriptor.
        const advisory = await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_advisory_home_1',
                canonicalServerUrl: 'https://advisory.example.test',
                revision: 3,
                endpoints: [{ kind: 'https', url: 'https://advisory.example.test' }],
            },
        });
        expect(profiles.buildHomeConnectionDescriptorForProfile(advisory)).toBeNull();

        // Scalars alone never synthesize a descriptor or revision 1.
        const anonymous = await profiles.upsertServerProfile({ serverUrl: 'https://anonymous.example.test', source: 'manual' });
        expect(profiles.buildHomeConnectionDescriptorForProfile(anonymous)).toBeNull();
        expect(profiles.buildHomeConnectionDescriptorForProfile({
            ...anonymous,
            serverIdentityId: 'srv_scalar_only',
            canonicalServerUrl: 'https://anonymous.example.test',
            publicServerUrl: 'https://ingress.example.test',
        })).toBeNull();
    });

    it('requires an explicit stable Home identity before strict adoption', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();

        await expect(profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: '',
                canonicalServerUrl: 'https://identity-required.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://identity-required.example.test' }],
            },
        })).rejects.toThrow('Invalid Home connection descriptor');
        expect(profiles.listServerProfiles().some((profile) => (
            profile.canonicalServerUrl === 'https://identity-required.example.test'
            || profile.serverUrl === 'https://identity-required.example.test'
        ))).toBe(false);
    });

    it('rejects a stable identity whose canonical URL belongs to another Home', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const existing = await profiles.upsertServerProfile({ serverUrl: 'https://claimed.example.test', source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(existing.serverUrl, 'srv_existing_home_1');

        await expect(profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_different_home_1',
                canonicalServerUrl: 'https://claimed.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://claimed.example.test' }],
            },
        })).rejects.toThrow('Home identity conflicts with URL');
        expect(profiles.getServerProfileById(existing.id)?.serverIdentityId).toBe('srv_existing_home_1');
    });

    it('preflights strict adoption with the canonical conflict rules without mutating profile, focus, or group state', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const existing = await profiles.upsertServerProfile({ serverUrl: 'https://claimed.example.test', source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(existing.serverUrl, 'srv_existing_home_1');
        await profiles.setActiveServerId(existing.id);
        await profiles.saveHomeViewState({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: 'srv_existing_home_1',
            groups: [{ id: 'homes', name: 'Homes', serverIds: ['srv_existing_home_1'] }],
        });
        const profilesBefore = profiles.listServerProfiles();
        const focusBefore = profiles.getActiveServerSnapshot();
        const homeViewBefore = profiles.loadHomeViewState();

        expect(profiles.preflightHomeProfileAdoption({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_preflight_home_1',
                canonicalServerUrl: 'https://preflight.example.test/',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://preflight.example.test/' }],
            },
        })).toEqual({
            canonicalServerUrl: 'https://preflight.example.test',
            serverIdentityId: 'srv_preflight_home_1',
            credentialWrite: 'required',
        });

        expect(() => profiles.preflightHomeProfileAdoption({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_different_home_1',
                canonicalServerUrl: 'https://claimed.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://claimed.example.test' }],
            },
        })).toThrow('Home identity conflicts with URL');
        expect(profiles.listServerProfiles()).toEqual(profilesBefore);
        expect(profiles.getActiveServerSnapshot()).toEqual(focusBefore);
        expect(profiles.loadHomeViewState()).toEqual(homeViewBefore);
    });

    it('does not persist profile or Home-view canonicalization while preflighting adoption', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        const rawState = JSON.stringify({
            activeServerId: 'legacy-home-b',
            activeServerIdIsExplicit: true,
            servers: {
                'legacy-home-a': {
                    id: 'legacy-home-a',
                    name: 'Legacy Home A',
                    serverUrl: 'https://legacy-home.example.test',
                    serverIdentityId: 'srv_legacy_preflight_home_1',
                    source: 'manual',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
                'legacy-home-b': {
                    id: 'legacy-home-b',
                    name: 'Legacy Home B',
                    serverUrl: 'https://legacy-home.example.test/',
                    serverIdentityId: 'srv_legacy_preflight_home_1',
                    source: 'manual',
                    createdAt: 2,
                    updatedAt: 2,
                    lastUsedAt: 2,
                },
            },
            accountServiceEndpoint: null,
            homeViewState: {
                version: 1,
                activeTargetKind: 'server',
                activeTargetId: 'legacy-home-b',
                groups: [{ id: 'homes', name: 'Homes', serverIds: ['legacy-home-a', 'legacy-home-b'] }],
            },
        });
        storage.set('server-state-v1', rawState);

        expect(profiles.preflightHomeProfileAdoption({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_new_preflight_home_1',
                canonicalServerUrl: 'https://new-preflight.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://new-preflight.example.test' }],
            },
        })).toEqual({
            canonicalServerUrl: 'https://new-preflight.example.test',
            serverIdentityId: 'srv_new_preflight_home_1',
            credentialWrite: 'required',
        });
        expect(storage.getString('server-state-v1')).toBe(rawState);

        // Ordinary reads expose the canonical projection but never rewrite raw state.
        expect(profiles.listServerProfiles()).toHaveLength(1);
        expect(storage.getString('server-state-v1')).toBe(rawState);

        // A successful explicit semantic no-op persists the latest canonical state.
        await profiles.setActiveServerId('srv_legacy_preflight_home_1', { scope: 'device' });
        expect(storage.getString('server-state-v1')).not.toBe(rawState);
    });

    it('preserves canonical/public transport URLs and exact unknown persisted source through same-profile adoption', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'future-home',
            activeServerIdIsExplicit: true,
            servers: {
                'future-home': {
                    id: 'future-home',
                    name: 'Future',
                    serverUrl: 'https://future.example.test',
                    source: 'Future-Directory-V2',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
            },
        }));
        expect(profiles.getServerProfileById('future-home')).toMatchObject({
            source: 'legacy',
            legacySource: 'Future-Directory-V2',
        });

        const adopted = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_transport_home_1',
                canonicalServerUrl: 'https://future.example.test',
                revision: 4,
                endpoints: [
                    { kind: 'https', url: 'https://public.example.test' },
                    { kind: 'iroh', endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['192.0.2.44:443'] },
                ],
            },
        });
        await profiles.upsertServerProfile({ serverUrl: 'https://unrelated.example.test', source: 'manual' });

        const persisted = JSON.parse(storage.getString('server-state-v1') ?? '{}') as {
            servers?: Record<string, { source?: string }>;
        };
        expect(persisted.servers?.['future-home']?.source).toBe('Future-Directory-V2');

        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.getServerProfileById(adopted.id)).toMatchObject({
            serverUrl: 'https://future.example.test',
            canonicalServerUrl: 'https://future.example.test',
            publicServerUrl: 'https://public.example.test',
            source: 'legacy',
            legacySource: 'Future-Directory-V2',
            homeConnectionDescriptor: {
                revision: 4,
                endpoints: expect.arrayContaining([{ kind: 'iroh',
                endpointId: 'b'.repeat(64),
                relayUrls: ['https://relay.example.test'],
                directAddresses: ['192.0.2.44:443'],
            }]),
            },
        });
    });

    it('updates runtime origin without changing stable Home profile fields', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const home = await profiles.upsertServerProfile({ serverUrl: 'https://home.example.test', source: 'manual' });
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        const before = profiles.getActiveServerSnapshot();
        const target = profiles.captureActiveServerRuntimeTarget();
        profiles.publishActiveServerRuntimeOrigin({ target, leaseId: 'lease-home', runtimeOrigin: 'http://127.0.0.1:4123', carrier: 'iroh' });
        const after = profiles.getActiveServerSnapshot();
        expect(after.runtimeOrigin).toBe('http://127.0.0.1:4123');
        expect(after.carrier).toBe('iroh');
        expect(after.serverUrl).toBe(before.serverUrl);
        expect(profiles.getServerProfileById(home.id)?.serverUrl).toBe('https://home.example.test');
    });

    it('publishes the live certificate endpoint only for the selected HTTPS origin', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const origin = 'https://home.example.test:8443';
        const home = await profiles.upsertServerProfile({ serverUrl: origin, source: 'manual' });
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        const target = profiles.captureActiveServerRuntimeTarget();
        const { createHomeCertificateEndpointSupervisor } = await import('@/sync/runtime/homeClientCertificates/endpoint');
        const supervisor = createHomeCertificateEndpointSupervisor({
            async startEndpoint() { return { handle: 'native-home', port: 4321, capability: 'private-admission' }; },
            async isEndpointListening() { return true; },
            async stopEndpoint() {},
        });
        const endpoint = await supervisor.acquire({ origin, bindingId: 'native-identity' });
        const certificateEndpoint = { origin, bindingId: 'native-identity', endpoint };
        const publication = { target, leaseId: endpoint.leaseId, runtimeOrigin: origin, carrier: 'https' as const, certificateEndpoint };

        try {
            expect(profiles.publishActiveServerRuntimeOrigin({ ...publication, runtimeOrigin: 'https://home.example.test:9443' })).toBe(false);
            expect(profiles.publishActiveServerRuntimeOrigin(publication)).toBe(true);
            expect(profiles.getActiveServerCertificateEndpoint()).toBe(certificateEndpoint);
            expect(JSON.stringify(profiles.getActiveServerSnapshot())).not.toContain('native-identity');
            expect(profiles.releaseActiveServerRuntimeOrigin({ target, leaseId: 'old-native-home' })).toBe(false);
            expect(profiles.getActiveServerCertificateEndpoint()).toBe(certificateEndpoint);
            expect(profiles.releaseActiveServerRuntimeOrigin(publication)).toBe(true);
            expect(profiles.getActiveServerCertificateEndpoint()).toBeNull();
        } finally {
            await endpoint.release();
        }
    });

    it('clears a transient runtime origin when focus moves to another Home', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const first = await profiles.upsertServerProfile({ serverUrl: 'https://first.example.test', source: 'manual' });
        const second = await profiles.upsertServerProfile({ serverUrl: 'https://second.example.test', source: 'manual' });
        await profiles.setActiveServerId(first.id, { scope: 'device' });
        const target = profiles.captureActiveServerRuntimeTarget();
        profiles.publishActiveServerRuntimeOrigin({ target, leaseId: 'lease-first', runtimeOrigin: 'http://127.0.0.1:4312', carrier: 'iroh' });
        await profiles.setActiveServerId(second.id, { scope: 'device' });
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
        expect(profiles.getActiveServerSnapshot().carrier).toBeUndefined();
    });

    it('fences focused runtime origin by focus basis and lease ownership', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const first = await profiles.upsertServerProfile({ serverUrl: 'https://first-origin.example.test', source: 'manual' });
        const second = await profiles.upsertServerProfile({ serverUrl: 'https://second-origin.example.test', source: 'manual' });

        await profiles.setActiveServerId(first.id, { scope: 'device' });
        const oldFirstTarget = profiles.captureActiveServerRuntimeTarget();
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: oldFirstTarget,
            leaseId: 'lease-first-old',
            runtimeOrigin: 'http://127.0.0.1:4101',
            carrier: 'iroh',
        })).toBe(true);

        await profiles.setActiveServerId(second.id, { scope: 'device' });
        const secondTarget = profiles.captureActiveServerRuntimeTarget();
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: secondTarget,
            leaseId: 'lease-second',
            runtimeOrigin: 'http://127.0.0.1:4102',
            carrier: 'iroh',
        })).toBe(true);
        expect(profiles.releaseActiveServerRuntimeOrigin({ target: oldFirstTarget, leaseId: 'lease-first-old' })).toBe(false);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: profiles.resolveServerProfileScopeId(second),
            runtimeOrigin: 'http://127.0.0.1:4102',
            carrier: 'iroh',
        });

        await profiles.setActiveServerId(first.id, { scope: 'device' });
        const newFirstTarget = profiles.captureActiveServerRuntimeTarget();
        expect(newFirstTarget).not.toEqual(oldFirstTarget);
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: newFirstTarget,
            leaseId: 'lease-first-new',
            runtimeOrigin: 'http://127.0.0.1:4103',
            carrier: 'iroh',
        })).toBe(true);
        expect(profiles.releaseActiveServerRuntimeOrigin({ target: oldFirstTarget, leaseId: 'lease-first-old' })).toBe(false);
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBe('http://127.0.0.1:4103');

        // Normal profile emissions change ActiveServerSnapshot.generation, but do
        // not invalidate the focused Home's lease basis.
        await profiles.upsertServerProfile({ serverUrl: 'https://unrelated-origin.example.test', source: 'manual' });
        expect(profiles.releaseActiveServerRuntimeOrigin({ target: newFirstTarget, leaseId: 'lease-first-new' })).toBe(true);
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
    });

    it('rejects a stale-generation release that reuses a lease id after refocus', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const first = await profiles.upsertServerProfile({ serverUrl: 'https://reused-first.example.test', source: 'manual' });
        const second = await profiles.upsertServerProfile({ serverUrl: 'https://reused-second.example.test', source: 'manual' });

        await profiles.setActiveServerId(first.id, { scope: 'device' });
        const staleTarget = profiles.captureActiveServerRuntimeTarget();
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: staleTarget,
            leaseId: 'lease-reused',
            runtimeOrigin: 'http://127.0.0.1:4201',
            carrier: 'iroh',
        })).toBe(true);

        // Refocus away and back: the native supervisor may hand out the same lease id.
        await profiles.setActiveServerId(second.id, { scope: 'device' });
        await profiles.setActiveServerId(first.id, { scope: 'device' });
        const currentTarget = profiles.captureActiveServerRuntimeTarget();
        expect(currentTarget).not.toEqual(staleTarget);
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: currentTarget,
            leaseId: 'lease-reused',
            runtimeOrigin: 'http://127.0.0.1:4202',
            carrier: 'iroh',
        })).toBe(true);

        expect(profiles.releaseActiveServerRuntimeOrigin({ target: staleTarget, leaseId: 'lease-reused' })).toBe(false);
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBe('http://127.0.0.1:4202');

        expect(profiles.releaseActiveServerRuntimeOrigin({ target: currentTarget, leaseId: 'lease-reused' })).toBe(true);
        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
    });

    it('invalidates the active runtime publication when the focused Home adopts a newer descriptor', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const descriptorV1 = {
            v: 1 as const,
            homeServerIdentityId: 'srv_descriptor_rotation',
            canonicalServerUrl: 'http://localhost:3010',
            revision: 1,
            endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
        };
        const home = await profiles.adoptHomeProfile({ descriptor: descriptorV1, source: 'qr' });
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        const staleTarget = profiles.captureActiveServerRuntimeTarget();
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: staleTarget,
            leaseId: 'lease-descriptor-v1',
            runtimeOrigin: 'http://127.0.0.1:4101',
            carrier: 'iroh',
        })).toBe(true);

        await profiles.adoptHomeProfile({
            descriptor: {
                ...descriptorV1,
                revision: 2,
                endpoints: [{ kind: 'iroh' as const, endpointId: 'b'.repeat(64) }],
            },
            source: 'account-directory',
        });

        expect(profiles.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
        expect(profiles.captureActiveServerRuntimeTarget()).not.toEqual(staleTarget);
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: staleTarget,
            leaseId: 'lease-descriptor-v1-late',
            runtimeOrigin: 'http://127.0.0.1:4102',
            carrier: 'iroh',
        })).toBe(false);
    });

    it('does not advance the focused Home generation when a non-focused Home adopts a newer descriptor', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const active = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_active_unchanged',
                canonicalServerUrl: 'https://active-unchanged.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://active-unchanged.example.test' }],
            },
        });
        const secondaryDescriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_secondary_updated',
            canonicalServerUrl: 'https://secondary-updated.example.test',
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: 'https://secondary-updated.example.test' }],
        };
        await profiles.adoptHomeProfile({ source: 'qr', descriptor: secondaryDescriptor });
        await profiles.setActiveServerId(active.id, { scope: 'device' });
        const before = profiles.getActiveServerSnapshot();
        const listener = vi.fn();
        const unsubscribe = profiles.subscribeActiveServer(listener);

        await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: { ...secondaryDescriptor, revision: 2 },
        });

        expect(profiles.getActiveServerSnapshot()).toBe(before);
        expect(listener).not.toHaveBeenCalled();
        unsubscribe();
    });

    it('returns a stable active server snapshot reference until the store changes', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://device.example.test',
            name: 'Device',
        });
        await profiles.setActiveServerId(created.id, { scope: 'device' });

        const first = profiles.getActiveServerSnapshot();
        const second = profiles.getActiveServerSnapshot();

        expect(second).toBe(first);

        const NativeURL = URL;
        let urlParses = 0;
        vi.stubGlobal('URL', class extends NativeURL {
            constructor(input: string | URL, base?: string | URL) {
                urlParses++;
                super(input, base);
            }
        });
        for (let i = 0; i < 100; i++) expect(profiles.getActiveServerSnapshot()).toBe(first);
        expect(urlParses).toBe(0);

        const next = await profiles.upsertServerProfile({
            serverUrl: 'https://next.example.test',
            name: 'Next',
        });
        await profiles.setActiveServerId(next.id, { scope: 'device' });

        const third = profiles.getActiveServerSnapshot();
        expect(third).not.toBe(first);
        expect(third.serverUrl).toBe('https://next.example.test');
    });

    it('publishes an unrelated profile mutation without invalidating the focused Home snapshot', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');

        const active = await profiles.upsertServerProfile({
            serverUrl: 'https://active.example.test',
            name: 'Active',
        });
        await profiles.setActiveServerId(active.id, { scope: 'device' });

        const first = profiles.getActiveServerSnapshot();
        const activeListener = vi.fn();
        const profileListener = vi.fn();
        const unsubscribeActive = profiles.subscribeActiveServer(activeListener);
        const unsubscribeProfiles = profiles.subscribeServerProfiles(profileListener);

        await profiles.upsertServerProfile({
            serverUrl: 'https://next.example.test',
            name: 'Next',
        });

        const second = profiles.getActiveServerSnapshot();

        expect(profileListener).toHaveBeenCalledOnce();
        expect(profileListener).toHaveBeenCalledWith(profiles.getServerProfilesGeneration());
        expect(second).toBe(first);
        expect(second.generation).toBe(first.generation);
        expect(activeListener).not.toHaveBeenCalled();
        unsubscribeActive();
        unsubscribeProfiles();
    });

    it('emits active server changes when selection becomes explicit without changing the URL', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('null');

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://device.example.test',
            name: 'Device',
        });

        expect(profiles.getActiveServerSnapshot().serverId).toBe(created.id);
        expect(profiles.isActiveServerSelectionExplicit()).toBe(false);

        const listener = vi.fn();
        const unsubscribe = profiles.subscribeActiveServer(listener);

        await profiles.setActiveServerId(created.id, { scope: 'device' });

        expect(profiles.isActiveServerSelectionExplicit()).toBe(true);
        expect(listener).toHaveBeenCalledOnce();
        unsubscribe();
    });

    it('keeps the Home view snapshot stable across unrelated profile writes and refreshes changed views', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        seedServerState(scope, homeAState());
        await profiles.saveHomeViewState({ version: 1, groups: [], activeTargetKind: 'server', activeTargetId: 'srv_home_a_marker_1' });
        const first = profiles.loadHomeViewState();
        expect(first).not.toBeNull();
        expect(profiles.loadHomeViewState()).toBe(first);
        await profiles.upsertServerProfile({ serverUrl: 'https://unrelated-home.example.test', name: 'Other' });
        expect(profiles.loadHomeViewState()).toBe(first);
        await profiles.saveHomeViewState({ version: 1,
            groups: [{ id: 'group-a', name: 'Home group', serverIds: ['srv_home_a_marker_1'], presentation: 'grouped' }],
            activeTargetKind: 'group', activeTargetId: 'group-a' });
        const changed = profiles.loadHomeViewState();
        expect(changed).not.toBe(first);
        expect(changed).toMatchObject({ activeTargetKind: 'group', activeTargetId: 'group-a' });
        expect(profiles.loadHomeViewState()).toBe(changed);
    });

    it('returns referentially stable profile lists while the persisted raw state is unchanged', async () => {
        // readPersistedState is on hot selector paths (17 call sites); re-parsing the whole
        // persisted blob per call costs real CPU and breaks referential stability for
        // consumers comparing identities. The parse must be cached by the raw string.
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://device.example.test',
            name: 'Device',
        });

        const firstList = profiles.listServerProfiles();
        const secondList = profiles.listServerProfiles();
        const firstEntry = firstList.find((profile) => profile.id === created.id);
        const secondEntry = secondList.find((profile) => profile.id === created.id);
        expect(firstEntry).toBeTruthy();
        expect(secondEntry).toBe(firstEntry);
        expect(profiles.getServerProfileById(created.id)).toBe(firstEntry);

        // A write must invalidate the cached parse.
        const baselineCount = firstList.length;
        await profiles.upsertServerProfile({
            serverUrl: 'https://next.example.test',
            name: 'Next',
        });
        expect(profiles.listServerProfiles()).toHaveLength(baselineCount + 1);
    });

    it('persists a shareable relay URL on the active server snapshot', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://relay.example.test',
            name: 'Relay',
        });
        await profiles.setActiveServerId(created.id, { scope: 'device' });
        await profiles.setServerProfileShareableUrl(created.id, 'https://relay.example.ts.net/path?token=abc#frag', {
            validatedAgainstServerUrl: 'http://127.0.0.1:3005/',
        });

        const snapshot = profiles.getActiveServerSnapshot();
        expect(snapshot.activeShareableServerUrl).toBe('https://relay.example.ts.net/path');
        expect(snapshot.activeShareableServerUrlValidatedAgainstServerUrl).toBe('http://127.0.0.1:3005');
        expect(profiles.getActiveServerUrl()).toBe('https://relay.example.test');
    });

    it('exposes device default and tab override server ids separately on web', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');

        const device = await profiles.upsertServerProfile({
            serverUrl: 'https://device.example.test',
            name: 'Device',
        });
        const tab = await profiles.upsertServerProfile({
            serverUrl: 'https://tab.example.test',
            name: 'Tab',
        });
        await profiles.setActiveServerId(device.id, { scope: 'device' });
        await profiles.setActiveServerId(tab.id, { scope: 'tab' });

        expect(profiles.getActiveServerId()).toBe(tab.id);
        expect(profiles.getActiveServerUrl()).toBe('https://tab.example.test');
        expect(profiles.getDeviceDefaultServerId()).toBe(device.id);
        expect(profiles.getTabActiveServerId()).toBe(tab.id);
    });

    it('keeps routine web Home targets tab-scoped while sharing device-global groups and default target', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');
        const homeA = await profiles.upsertServerProfile({ serverUrl: 'https://a.example.test', name: 'A' });
        const homeB = await profiles.upsertServerProfile({ serverUrl: 'https://b.example.test', name: 'B' });
        await profiles.setActiveServerId(homeA.id, { scope: 'device' });
        await profiles.saveHomeViewState({
            version: 1,
            groups: [{ id: 'all', name: 'All', serverIds: [homeA.id, homeB.id], presentation: 'grouped' }],
            activeTargetKind: 'server',
            activeTargetId: homeA.id,
        });

        await selection.updateEffectiveHomeViewState(() => ({
            version: 1,
            groups: [{ id: 'all', name: 'All', serverIds: [homeA.id, homeB.id], presentation: 'grouped' }],
            activeTargetKind: 'group',
            activeTargetId: 'all',
        }), { scope: 'tab' });

        expect(profiles.loadHomeViewState()).toMatchObject({
            activeTargetKind: 'server',
            activeTargetId: homeA.id,
        });
        expect(selection.loadEffectiveHomeViewState()).toMatchObject({
            activeTargetKind: 'group',
            activeTargetId: 'all',
        });

        const secondTab = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => secondTab.get(key) ?? null,
            setItem: (key: string, value: string) => void secondTab.set(key, value),
            removeItem: (key: string) => void secondTab.delete(key),
        });
        expect(selection.loadEffectiveHomeViewState()).toMatchObject({
            groups: [{ id: 'all', serverIds: [homeA.id, homeB.id] }],
            activeTargetKind: 'server',
            activeTargetId: homeA.id,
        });
    });

    it('repairs a removed tab-scoped Home target before New Session resolves and does not resurrect it', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');
        const homeA = await profiles.upsertServerProfile({ serverUrl: 'https://a.example.test', name: 'A' });
        const homeB = await profiles.upsertServerProfile({ serverUrl: 'https://b.example.test', name: 'B' });
        await profiles.setServerProfileIdentityForUrl(homeB.serverUrl, 'srv_home_b');
        await profiles.setActiveServerId(homeA.id, { scope: 'device' });
        await profiles.saveHomeViewState({
            version: 1,
            groups: [],
            activeTargetKind: 'server',
            activeTargetId: homeA.id,
        });
        await selection.updateEffectiveHomeViewState((current) => ({
            ...current,
            activeTargetKind: 'server',
            activeTargetId: homeB.id,
        }), { scope: 'tab' });
        expect(selection.loadEffectiveHomeViewState()).toMatchObject({
            activeTargetKind: 'server',
            activeTargetId: 'srv_home_b',
        });

        await profiles.removeServerProfile(homeB.id);

        const effective = selection.loadEffectiveHomeViewState();
        expect(effective).toMatchObject({
            activeTargetKind: 'server',
            activeTargetId: homeA.id,
        });
        expect(globalThis.sessionStorage.getItem('homeViewActiveTargetV1')).toBeNull();
        expect(resolver.getNewSessionServerTargeting({
            activeServerId: profiles.getActiveServerId(),
            availableServerIds: profiles.listServerProfiles().map(profiles.resolveServerProfileScopeId),
            settings: {
                serverSelectionGroups: effective?.groups ?? [],
                serverSelectionActiveTargetKind: effective?.activeTargetKind ?? null,
                serverSelectionActiveTargetId: effective?.activeTargetId ?? null,
            },
        })).toEqual({ allowedServerIds: [homeA.id], pickerEnabled: false });

        await profiles.upsertServerProfile({ serverUrl: 'https://b.example.test', name: 'B again' });
        expect(selection.loadEffectiveHomeViewState()).toMatchObject({
            activeTargetKind: 'server',
            activeTargetId: homeA.id,
        });
    });

    it('publishes matching cross-tab profile state writes while preserving this tab override', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test');
        const profiles = await importSeparateInstance();
        const device = await profiles.upsertServerProfile({ serverUrl: 'https://device.example.test', name: 'Device' });
        const tab = await profiles.upsertServerProfile({ serverUrl: 'https://tab.example.test', name: 'Tab' });
        await profiles.setActiveServerId(device.id, { scope: 'device' });
        await profiles.setActiveServerId(tab.id, { scope: 'tab' });

        const profileGenerations: number[] = [];
        const activeIds: string[] = [];
        const homeViewChanges: number[] = [];
        const accountEndpoints: Array<string | null> = [];
        const unsubscribers = [
            profiles.subscribeServerProfiles((generation) => profileGenerations.push(generation)),
            profiles.subscribeActiveServer((snapshot) => activeIds.push(snapshot.serverId)),
            profiles.subscribeHomeViewState(() => homeViewChanges.push(1)),
            profiles.subscribeAccountServiceEndpoint((endpoint) => accountEndpoints.push(endpoint?.url ?? null)),
        ];

        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        const persisted = JSON.parse(web.store.get(key) ?? '{}') as Record<string, unknown>;
        const externalProfile = {
            id: 'external-profile',
            name: 'External',
            serverUrl: 'https://external.example.test',
            source: 'manual',
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: 1,
        };
        web.store.set(key, JSON.stringify({
            ...persisted,
            activeServerId: 'external-profile',
            activeServerIdIsExplicit: true,
            servers: {
                ...(persisted.servers as Record<string, unknown>),
                'external-profile': externalProfile,
            },
            accountServiceEndpoint: { url: 'https://accounts.example.test', source: 'user' },
            homeViewStateInitialized: true,
            homeViewState: {
                version: 1,
                groups: [],
                activeTargetKind: 'server',
                activeTargetId: 'external-profile',
            },
        }));
        web.emitStorage(key);

        expect(profileGenerations).toHaveLength(1);
        expect(homeViewChanges).toHaveLength(1);
        expect(accountEndpoints).toEqual(['https://accounts.example.test']);
        expect(activeIds).toEqual([]);
        expect(profiles.getDeviceDefaultServerId()).toBe('external-profile');
        expect(profiles.getActiveServerId()).toBe(tab.id);
        expect(profiles.listServerProfiles().some((profile) => profile.id === 'external-profile')).toBe(true);

        // A profile-only write still publishes to profile subscribers, but a label
        // edit is not part of the focused ActiveServerSnapshot and must not
        // invalidate its generation/reference or publish an active-server event.
        const activeBeforeRename = profiles.getActiveServerSnapshot();
        const renamed = JSON.parse(web.store.get(key) ?? '{}') as Record<string, unknown>;
        const renamedServers = renamed.servers as Record<string, Record<string, unknown>>;
        web.store.set(key, JSON.stringify({
            ...renamed,
            servers: {
                ...renamedServers,
                [tab.id]: { ...(renamedServers[tab.id] ?? {}), name: 'Tab renamed elsewhere' },
            },
        }));
        web.emitStorage(key);

        expect(profileGenerations).toHaveLength(2);
        expect(activeIds).toEqual([]);
        expect(profiles.getActiveServerSnapshot()).toBe(activeBeforeRename);
        expect(profiles.getActiveServerId()).toBe(tab.id);
        for (const unsubscribe of unsubscribers) unsubscribe();
    });

    it.each([false, true])('publishes Home removal and re-add to the other tab (read before delivery: %s)', async (readBeforeDelivery) => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test');
        const writingTab = await importSeparateInstance();
        const home = await writingTab.upsertServerProfile({ serverUrl: 'https://removed.example.test', name: 'Removable Home' });
        const observingTab = await importSeparateInstance();
        expect(observingTab.getServerProfileById(home.id)?.id).toBe(home.id);

        const observed: Array<string | undefined> = [];
        const unsubscribe = observingTab.subscribeServerProfiles(() => {
            observed.push(observingTab.getServerProfileById(home.id)?.id);
        });
        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        try {
            const beforeRemoval = web.store.get(key) ?? null;
            await writingTab.removeServerProfile(home.id);
            if (readBeforeDelivery) expect(observingTab.getServerProfileById(home.id)).toBeNull();
            web.emitStorage(key, beforeRemoval);

            const beforeReadd = web.store.get(key) ?? null;
            const readded = await writingTab.upsertServerProfile({ serverUrl: home.serverUrl, name: home.name });
            if (readBeforeDelivery) expect(observingTab.getServerProfileById(readded.id)?.id).toBe(readded.id);
            web.emitStorage(key, beforeReadd);
            expect(readded.id).toBe(home.id);
            expect(observed).toEqual([undefined, home.id]);
        } finally {
            unsubscribe();
        }
    });

    it.each([false, true])('publishes a queued Home removal after two storage writes (also read the second: %s)', async readSecondWrite => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test');
        const writingTab = await importSeparateInstance();
        const home = await writingTab.upsertServerProfile({ serverUrl: 'https://removed.example.test', name: 'Removable Home' });
        const activeId = writingTab.getActiveServerId();
        await writingTab.setActiveServerId(activeId, { scope: 'device' });
        const observingTab = await importSeparateInstance();
        expect(observingTab.getServerProfileById(home.id)?.id).toBe(home.id);

        const histories: Array<{ hasHome: boolean; activeId: string }> = [];
        const endpoints: Array<string | undefined> = [];
        const activeChanged = vi.fn();
        const viewChanged = vi.fn();
        const stops = [
            observingTab.subscribeServerProfiles(() => histories.push({
                hasHome: observingTab.getServerProfileById(home.id) !== null,
                activeId: observingTab.getActiveServerId(),
            })),
            observingTab.subscribeAccountServiceEndpoint(endpoint => endpoints.push(endpoint?.url)),
            observingTab.subscribeActiveServer(activeChanged),
            observingTab.subscribeHomeViewState(viewChanged),
        ];
        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        const persisted = () => web.store.get(key) ?? null;
        const remoteEndpoint = 'https://accounts-other-tab.example.test';
        try {
            const beforeRemoval = persisted();
            await writingTab.removeServerProfile(home.id);
            expect(observingTab.getServerProfileById(home.id)).toBeNull();
            const removal = persisted();
            await writingTab.setAccountServiceEndpoint({ url: remoteEndpoint, source: 'user' });
            const afterSecondWrite = persisted();
            expect(afterSecondWrite).not.toBe(removal);
            if (readSecondWrite) expect(observingTab.getAccountServiceEndpointSnapshot()?.url).toBe(remoteEndpoint);
            expect(histories).toEqual([]);

            web.emitStorage(key, beforeRemoval, removal);
            expect.soft(histories).toEqual([{ hasHome: false, activeId }]);
            web.emitStorage(key, removal, afterSecondWrite);
            expect.soft(histories).toEqual([{ hasHome: false, activeId }]);
            expect.soft(endpoints).toEqual([remoteEndpoint, remoteEndpoint]);

            // Replay the original event. Its old bytes are a comparison basis; readers still see current storage.
            web.emitStorage(key, beforeRemoval, removal);
            expect.soft(histories).toEqual([{ hasHome: false, activeId }, { hasHome: false, activeId }]);
            expect.soft(endpoints).toEqual([remoteEndpoint, remoteEndpoint, remoteEndpoint]);

            const localEndpoint = 'https://accounts-this-tab.example.test';
            await observingTab.setAccountServiceEndpoint({ url: localEndpoint, source: 'user' });
            expect.soft(endpoints.at(-1)).toBe(localEndpoint);
            expect.soft(endpoints).toHaveLength(4);
            expect.soft(histories).toHaveLength(2);
            expect(viewChanged).not.toHaveBeenCalled();
            // Browsers do not echo local writes. Simulate an echo to exercise the observer against them.
            web.emitStorage(key, afterSecondWrite, persisted());
            expect(endpoints.slice(-2)).toEqual([localEndpoint, localEndpoint]);
            expect(observingTab.getAccountServiceEndpointSnapshot()?.url).toBe(localEndpoint);
            expect(observingTab.getServerProfileById(home.id)).toBeNull();
            expect.soft(histories).toHaveLength(2);
            expect(activeChanged).not.toHaveBeenCalled();
            expect(viewChanged).not.toHaveBeenCalled();
        } finally {
            stops.forEach(stop => stop());
        }
    });

    it.each([
        { name: 'another tab without an early read', local: false, earlyRead: false },
        { name: 'another tab after an early read', local: false, earlyRead: true },
        { name: 'this tab with a storage echo', local: true, earlyRead: false },
    ])('publishes the fallback once when the active Home is removed in $name', async ({ local, earlyRead }) => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test');
        const writingTab = await importSeparateInstance();
        for (const seeded of writingTab.listServerProfiles()) await writingTab.removeServerProfile(seeded.id);
        const fallback = await writingTab.upsertServerProfile({ serverUrl: 'https://fallback.example.test', name: 'Fallback Home' });
        const active = await writingTab.upsertServerProfile({ serverUrl: 'https://active.example.test', name: 'Active Home' });
        await writingTab.setActiveServerId(active.id, { scope: 'device' });

        const observingTab = await importSeparateInstance();
        const initial = observingTab.getActiveServerSnapshot();
        expect(initial.serverId).toBe(active.id);
        const changed = vi.fn();
        const stop = observingTab.subscribeActiveServer(changed);
        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        try {
            const oldValue = web.store.get(key) ?? null;
            await (local ? observingTab : writingTab).removeServerProfile(active.id);
            if (earlyRead) expect(observingTab.getActiveServerSnapshot().serverId).toBe(fallback.id);
            expect(changed).toHaveBeenCalledTimes(local ? 1 : 0);

            web.emitStorage(key, oldValue);
            expect(changed).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ serverId: fallback.id, serverUrl: fallback.serverUrl }),
                { followsOtherTab: !local },
            );
            expect(observingTab.getActiveServerSnapshot().generation).toBeGreaterThan(initial.generation);
            web.emitStorage(key, oldValue);
            expect(changed).toHaveBeenCalledTimes(1);
        } finally {
            stop();
        }
    });

    it('publishes a changed descriptor from another tab without publishing a Home view change', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test');
        const observingTab = await importSeparateInstance();
        const serverUrl = 'https://descriptor-home.example.test';
        const descriptor = {
            v: 1 as const, homeServerIdentityId: 'srv_cross_tab_descriptor', canonicalServerUrl: serverUrl, revision: 7,
            endpoints: [{ kind: 'https' as const, url: serverUrl }],
        };
        const profile = await observingTab.adoptHomeProfile({ source: 'qr', descriptor });
        await observingTab.setActiveServerId(profile.id, { scope: 'tab' });
        const active = vi.fn();
        const view = vi.fn();
        const unsubscribeActive = observingTab.subscribeActiveServer(active);
        const unsubscribeView = observingTab.subscribeHomeViewState(view);
        try {
            const changed = { ...descriptor, revision: 8 };
            const writingTab = await importSeparateInstance();
            await writingTab.reconcileServerProfileHomeConnectionDescriptor({
                serverUrl, observedServerIdentityId: descriptor.homeServerIdentityId, descriptor: changed,
            });

            const key = `${scopedStorageId('server-profiles', scope)}:home-descriptor-cache-v1`;
            web.emitStorage(key);
            web.emitStorage(key);
            expect(active).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                serverId: descriptor.homeServerIdentityId, connectionDescriptorRevision: 8,
            }));
            expect(view).not.toHaveBeenCalled();
        } finally {
            unsubscribeActive();
            unsubscribeView();
        }
    });

    it('does not publish an unrelated first cross-tab write when subscribed before reading the active snapshot', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test');
        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        web.store.set(key, JSON.stringify(homeAState()));
        const profiles = await importSeparateInstance();
        const activeListener = vi.fn();
        const profileListener = vi.fn();
        const unsubscribeActive = profiles.subscribeActiveServer(activeListener);
        const unsubscribeProfiles = profiles.subscribeServerProfiles(profileListener);
        const persisted = JSON.parse(web.store.get(key) ?? '{}') as Record<string, unknown>;

        web.store.set(key, JSON.stringify({
            ...persisted,
            servers: {
                ...(persisted.servers as Record<string, unknown>),
                unrelated: {
                    id: 'unrelated',
                    name: 'Unrelated',
                    serverUrl: 'https://unrelated.example.test',
                    source: 'manual',
                    createdAt: 3,
                    updatedAt: 3,
                    lastUsedAt: 3,
                },
            },
        }));
        web.emitStorage(key);

        expect(profileListener).toHaveBeenCalledOnce();
        expect(activeListener).not.toHaveBeenCalled();
        unsubscribeActive();
        unsubscribeProfiles();
    });

    it('preserves a disjoint mutation when two current tabs overlap whole-state updates', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('https://origin.example.test');

        const tabB = profiles;
        const profile = await tabB.upsertServerProfile({
            serverUrl: 'https://home.example.test',
            name: 'Home before B',
            source: 'manual',
        });
        const tabA = await importSeparateInstance();
        const stateKey = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        const sharedStorage = globalThis.window.localStorage;
        const originalGetItem = sharedStorage.getItem.bind(sharedStorage);
        let interleaved = false;
        let tabAWrite: ReturnType<typeof tabA.setAccountServiceEndpoint> | null = null;

        sharedStorage.getItem = (key: string): string | null => {
            const captured = originalGetItem(key);
            if (!interleaved && key === stateKey) {
                interleaved = true;
                tabAWrite = tabA.setAccountServiceEndpoint({
                    url: 'https://accounts.example.test',
                    source: 'user',
                });
            }
            return captured;
        };

        // Tab B has captured the old whole state. Tab A commits a disjoint valid
        // mutation before B resumes and adopts its profile from that base.
        await tabB.adoptHomeProfile({
            descriptor: { serverUrl: profile.serverUrl },
            source: 'manual',
            suggestedName: 'Home adopted by B',
            preserveUserLabel: false,
        });
        await tabAWrite;

        expect(interleaved).toBe(true);
        expect(tabA.getServerProfileById(profile.id)?.name).toBe('Home adopted by B');
        expect(tabA.getAccountServiceEndpointSnapshot()).toEqual({
            url: 'https://accounts.example.test',
            source: 'user',
        });
    });

    it('rejects web persisted mutations when browser-wide locking is unavailable without changing raw state', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const web = stubWebRuntime('https://origin.example.test', { locks: false });
        const key = `${scopedStorageId('server-profiles', scope)}:server-state-v1`;
        const raw = JSON.stringify(homeAState());
        web.store.set(key, raw);

        await expect(profiles.adoptHomeProfile({
            descriptor: { serverUrl: 'https://home-a.example.test' },
            source: 'manual',
            suggestedName: 'Adopted',
        })).rejects.toThrow(
            'Browser storage locking is unavailable',
        );
        expect(web.store.get(key)).toBe(raw);
    });

    it('applies native persisted mutations immediately while retaining the Promise API', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();

        const mutation = profiles.upsertServerProfile({
            serverUrl: 'https://native-immediate.example.test',
            name: 'Native immediate',
        });
        expect(profiles.listServerProfiles()).toContainEqual(expect.objectContaining({
            serverUrl: 'https://native-immediate.example.test',
            name: 'Native immediate',
        }));

        await expect(mutation).resolves.toMatchObject({
            serverUrl: 'https://native-immediate.example.test',
        });
    });

    it('has no hosted Home on native without a build profile', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);
        expect(profiles.getActiveServerUrl()).toBe('');
    });

    it('keeps a custom baked Home independent of the Cloud setup choice', () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: 'https://custom-home.example.test' } }));
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = 'setup.relay.allowHappierCloud';
        expect(profiles.getActiveServerUrl()).toBe('https://custom-home.example.test');
    });

    it('does not seed Happier Cloud on native when build policy denies the setup surface policy gate', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: 'https://api.happier.dev' } }));
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = 'setup.relay.allowHappierCloud';

        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);
        expect(profiles.getActiveServerUrl()).not.toBe('https://api.happier.dev');
    });

    it.each(['native', 'desktop', 'hosted-web', 'docker-web'])('starts a fresh alpha %s without a Home nobody chose', (surface) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL', 'alpha');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({
            accountService: { url: 'https://api.happier.dev' },
            home: { url: 'https://api.happier.dev', webappUrl: 'https://cloud.happier.dev' },
        }));
        if (surface === 'desktop') {
            stubWebRuntime('http://tauri.localhost');
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => null });
        }
        if (surface === 'hosted-web') stubWebRuntime('https://alpha.happier.dev');
        if (surface === 'docker-web') {
            stubWebRuntimeWithRuntimeConfig('https://alpha.happier.dev', { serverUrl: 'https://docker-home.example.test' });
        }
        const homes = surface === 'docker-web' ? ['https://docker-home.example.test'] : [];
        expect(profiles.getActiveServerUrl()).toBe(homes[0] ?? '');
        expect(profiles.listServerProfiles().map((profile) => profile.serverUrl)).toEqual(homes);
        expect(profiles.resolveSelectedAccountServiceEndpoint().url).toBe('');
    });

    it.each([
        { surface: 'phone', saved: ['https://api.happier.dev', 'https://own-home.example.test'] },
        { surface: 'desktop', saved: ['https://api.happier.dev', 'https://own-home.example.test'] },
        { surface: 'its own web', saved: ['https://own-home.example.test'] },
    ])('keeps the Home of a release build saved beside the only Home the person added on $surface', async ({ surface, saved }) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: 'https://api.happier.dev' } }));
        if (surface === 'desktop') {
            stubWebRuntime('http://tauri.localhost');
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => null });
        }
        if (surface === 'its own web') stubWebRuntime('https://own-home.example.test');

        await profiles.upsertServerProfile({ serverUrl: 'https://own-home.example.test', source: 'manual' });

        expect(profiles.listServerProfiles().map((profile) => profile.serverUrl).sort()).toEqual(saved);
    });

    it('seeds a same-origin server profile on web when no preconfigured env exists', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        stubWebRuntime('https://selfhost.example.test');

        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://selfhost.example.test')).toBe(true);
        expect(profiles.getActiveServerUrl()).toBe('https://selfhost.example.test');
        expect(profiles.getActiveServerId()).toBeTruthy();
        // Opening the Home's own UI is an entry to that Home even without ?server=.
        expect(profiles.getActiveServerSnapshot().isSelectionExplicit).toBe(true);
    });

    it.each([
        { configured: 'https://selfhost.example.test/home', selected: 'https://selfhost.example.test/home', explicit: true },
        { configured: 'https://selfhost.example.test/home', selected: 'https://selfhost.example.test/other', explicit: false },
        { configured: 'https://api.example.test/home', selected: 'https://api.example.test/home', explicit: false },
    ])('recognizes the serving Home only at the configured browser endpoint ($selected)', async ({ configured, selected, explicit }) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = configured;
        process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS = JSON.stringify([selected]);
        stubWebRuntime('https://selfhost.example.test');

        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverUrl: selected,
            isSelectionExplicit: explicit,
        });
    });

    it('avoids seeding Metro/local UI origins as a relay server in stack context', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        delete process.env.EXPO_PUBLIC_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        stubWebRuntime('http://localhost:8081');

        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'http://localhost:8081')).toBe(false);
        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);
        expect(profiles.getActiveServerUrl()).toBe('');
    });

    it('avoids seeding Metro/local UI origins as a relay server when stack context comes from runtime config', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        delete process.env.EXPO_PUBLIC_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        stubWebRuntimeWithRuntimeConfig('http://127.0.0.1:8081', { serverContext: 'stack' });

        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'http://127.0.0.1:8081')).toBe(false);
        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);
        expect(profiles.getActiveServerUrl()).toBe('');
    });

    it('dedupes loopback-equivalent servers and prefers same-origin on web', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        stubWebRuntime('http://qa-stack.localhost:24577');

        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set(
            'server-state-v1',
            JSON.stringify({
                activeServerIdIsExplicit: true,
                activeServerId: 'localhost-24577',
                servers: {
                    'qa-stack.localhost-24577': {
                        id: 'qa-stack.localhost-24577',
                        name: 'Stack',
                        serverUrl: 'http://qa-stack.localhost:24577/',
                        createdAt: 100,
                        updatedAt: 200,
                        lastUsedAt: 200,
                        source: 'url',
                    },
                    'localhost-24577': {
                        id: 'localhost-24577',
                        name: 'Local',
                        serverUrl: 'http://localhost:24577/',
                        createdAt: 150,
                        updatedAt: 250,
                        lastUsedAt: 250,
                        source: 'url',
                    },
                },
            }),
        );

        const all = profiles.listServerProfiles();

        expect(all.length).toBe(1);
        expect(profiles.getActiveServerUrl()).toBe('http://qa-stack.localhost:24577');
        expect(profiles.getActiveServerId()).toBe('qa-stack.localhost-24577');
    });

    it('dedupes equivalent servers without rewriting the explicit active server id when no same-origin override exists', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set(
            'server-state-v1',
            JSON.stringify({
                activeServerIdIsExplicit: true,
                activeServerId: 'manual-id',
                servers: {
                    'manual-id': {
                        id: 'manual-id',
                        name: 'Manual Active',
                        serverUrl: 'https://api.example.test',
                        createdAt: 100,
                        updatedAt: 200,
                        lastUsedAt: 999,
                        source: 'manual',
                    },
                    'stack-id': {
                        id: 'stack-id',
                        name: 'Stack Seeded',
                        serverUrl: 'https://api.example.test',
                        createdAt: 150,
                        updatedAt: 250,
                        lastUsedAt: 0,
                        source: 'stack-env',
                    },
                },
            }),
        );

        expect(profiles.listServerProfiles()).toHaveLength(1);
        expect(profiles.getActiveServerUrl()).toBe('https://api.example.test');
        expect(profiles.getActiveServerId()).toBe('manual-id');
    });

    it('uses a stored server identity as the active durable scope id while preserving the profile id', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Relay' });
        await profiles.setActiveServerId(created.id, { scope: 'device' });

        expect(profiles.getActiveServerSnapshot().serverId).toBe(created.id);

        await profiles.setServerProfileIdentityForUrl('https://relay.example.test', 'srv_identity_123');

        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: 'srv_identity_123',
            serverUrl: 'https://relay.example.test',
        });
        expect(profiles.getActiveServerId()).toBe('srv_identity_123');
        expect(profiles.getDeviceDefaultServerScopeId()).toBe('srv_identity_123');
        expect(profiles.resolveServerProfileScopeIdForIdentifier(created.id)).toBe('srv_identity_123');
        expect(profiles.resolveServerProfileScopeIdForIdentifier('srv_identity_123')).toBe('srv_identity_123');
        expect(profiles.areServerProfileIdentifiersEquivalent(created.id, 'srv_identity_123')).toBe(true);
        expect(profiles.areServerProfileIdentifiersEquivalent(created.id, 'missing-server')).toBe(false);
        const address = { serverId: created.id, sessionId: 'session' };
        const visual = { toolName: 'session_board_item_upsert', state: 'completed', address,
            input: { itemId: 'note', expectedItemRevision: null,
                item: { v: 1, title: 'Note', frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
                    source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Note' } } } } },
            result: { v: 1, serverId: 'srv_identity_123', sessionId: 'session', itemDestination: 'transcript', destination: null,
                result: { operation: 'upsert_item', itemId: 'note', itemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ', outcome: 'created' } } };
        expect(resolveTranscriptSessionBoardItemReference(visual)).toMatchObject({ address, itemId: 'note' });
        expect(resolveTranscriptSessionBoardItemReference({ ...visual, result: { ...visual.result, serverId: 'srv_foreign_home' } })).toBeNull();
        expect(profiles.getServerProfileById('srv_identity_123')?.id).toBe(created.id);
        expect(profiles.getServerProfileLegacyServerIds('srv_identity_123')).toContain(created.id);
    });

    it('projects identifier scopes once per profile set and refreshes them after a profile mutation', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const created = await profiles.upsertServerProfile({ serverUrl: 'https://scope.example.test', name: 'Scope' });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_scope_one');
        expect(profiles.resolveServerProfileScopeIdForIdentifier('srv_scope_one')).toBe('srv_scope_one');

        // Count real profile-set enumeration; no domain decision is substituted.
        const values = vi.spyOn(Object, 'values');
        const entries = vi.spyOn(Object, 'entries');
        let enumerations: number;
        try {
            for (let index = 0; index < 20; index += 1) {
                expect(profiles.resolveServerProfileScopeIdForIdentifier('srv_scope_one')).toBe('srv_scope_one');
                expect(profiles.resolveServerProfileScopeIdForIdentifier(created.id)).toBe('srv_scope_one');
                expect(profiles.areServerProfileIdentifiersEquivalent(created.id, 'srv_scope_one')).toBe(true);
            }
            enumerations = [...values.mock.calls, ...entries.mock.calls].filter(([input]) => (
                Object.prototype.hasOwnProperty.call(input, created.id)
            )).length;
        } finally { values.mockRestore(); entries.mockRestore(); }
        expect(enumerations).toBe(0);

        const second = await profiles.upsertServerProfile({ serverUrl: 'https://second-scope.example.test', name: 'Second' });
        expect(profiles.resolveServerProfileScopeIdForIdentifier(second.id)).toBe(second.id);
        await profiles.setServerProfileIdentityForUrl(second.serverUrl, 'srv_scope_two');
        expect(profiles.resolveServerProfileScopeIdForIdentifier(second.id)).toBe('srv_scope_two');
        expect(profiles.resolveServerProfileScopeIdForIdentifier(created.id)).toBe('srv_scope_one');
        expect(profiles.resolveServerProfileScopeIdForIdentifier('srv_scope_two')).toBe('srv_scope_two');
        expect(profiles.resolveServerProfileScopeIdForIdentifier('unknown-home')).toBe('unknown-home');
    });

    it('captures profile identifiers once for a Workspace resolution and sees the next identity publication', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        stubWebRuntime('https://scope.example.test');
        const created = await profiles.upsertServerProfile({ serverUrl: 'https://scope.example.test', name: 'Scope' });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_scope_one');
        const captured = profiles.captureServerProfileScopeResolver();
        expect(profiles.captureServerProfileScopeResolver()).toBe(captured);
        const refs = Array.from({ length: 100 }, (_, index) => ({
            id: `workspace-${index}`, serverId: created.id, machineId: 'machine', rootPath: `/workspace-${index}`,
            label: null, createdAtMs: 0, lastOpenedAtMs: null,
        }));
        const reads = vi.spyOn(window.localStorage, 'getItem');
        let acquisitions: number;
        try {
            for (let publication = 0; publication < 3; publication += 1) {
                for (let machine = 0; machine < 138; machine += 1) {
                    expect(captured(created.id)).toBe('srv_scope_one');
                    expect(captured('srv_scope_one')).toBe('srv_scope_one');
                }
            }
            expect(reads.mock.calls.filter(([key]) => key.endsWith(':server-state-v1'))).toHaveLength(0);
            expect(resolveWorkspaceRefById(refs, 'workspace-99', 'srv_scope_one')).toMatchObject({
                kind: 'resolved', ref: refs[99],
            });
            acquisitions = reads.mock.calls.filter(([key]) => key.endsWith(':server-state-v1')).length;
        } finally { reads.mockRestore(); }
        expect(acquisitions).toBe(1);

        const second = await profiles.upsertServerProfile({ serverUrl: 'https://second.example.test', name: 'Second' });
        await profiles.setServerProfileIdentityForUrl(second.serverUrl, 'srv_scope_two');
        const nextCaptured = profiles.captureServerProfileScopeResolver();
        expect(nextCaptured).not.toBe(captured);
        expect(nextCaptured(second.id)).toBe('srv_scope_two');
        expect(captured(second.id)).toBe(second.id);
        // Bulk consumers use the same equivalence policy as fresh scalar
        // readers, including unknown and empty identifiers.
        const identifiers = [created.id, 'srv_scope_one', second.id, 'srv_scope_two', 'unknown-home', ''];
        for (const left of identifiers) for (const right of identifiers) {
            expect(profiles.areServerProfileIdentifiersEquivalent(left, right, nextCaptured))
                .toBe(profiles.areServerProfileIdentifiersEquivalent(left, right));
        }
        const nextRefs = refs.map(ref => ({ ...ref, serverId: second.id }));
        expect(resolveWorkspaceRefById(nextRefs, 'workspace-99', 'srv_scope_two')).toMatchObject({
            kind: 'resolved', ref: nextRefs[99],
        });
        expect(profiles.resolveServerProfileScopeIdForIdentifier(created.id)).toBe('srv_scope_one');
    });

    it('resolves a portable server identity to its current device-local routing profile', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://relay.example.test',
            name: 'Relay',
        });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_identity_123');

        expect(profiles.resolveServerProfileForPortableIdentity('srv_identity_123')).toEqual(
            expect.objectContaining({
                kind: 'resolved',
                serverIdentityId: 'srv_identity_123',
                profile: expect.objectContaining({
                    id: created.id,
                    serverIdentityId: 'srv_identity_123',
                }),
            }),
        );
    });

    it('does not invalidate the active server generation when the same identity is learned again', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Relay' });
        await profiles.setActiveServerId(created.id, { scope: 'device' });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_identity_123');
        const before = profiles.getActiveServerSnapshot();
        expect(profiles.getServerProfileById('srv_identity_123')).toMatchObject({
            id: created.id,
            serverIdentityId: 'srv_identity_123',
        });
        expect(profiles.listServerProfiles().filter((profile) => (
            profile.serverUrl === created.serverUrl
            || profile.serverIdentityId === 'srv_identity_123'
        ))).toHaveLength(1);
        const listener = vi.fn();
        const unsubscribe = profiles.subscribeActiveServer(listener);

        const learned = await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_identity_123');

        expect(learned?.serverIdentityId).toBe('srv_identity_123');
        expect(profiles.getActiveServerSnapshot()).toBe(before);
        expect(listener).not.toHaveBeenCalled();
        unsubscribe();
    });

    it('publishes non-focused identity learning only to profile subscribers', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();

        const active = await profiles.upsertServerProfile({ serverUrl: 'https://active.example.test', name: 'Active' });
        const secondary = await profiles.upsertServerProfile({ serverUrl: 'https://secondary.example.test', name: 'Secondary' });
        await profiles.setActiveServerId(active.id, { scope: 'device' });
        const before = profiles.getActiveServerSnapshot();
        const activeListener = vi.fn();
        const profileListener = vi.fn();
        const unsubscribeActive = profiles.subscribeActiveServer(activeListener);
        const unsubscribeProfiles = profiles.subscribeServerProfiles(profileListener);

        const learned = await profiles.setServerProfileIdentityForUrl(secondary.serverUrl, 'srv_secondary_identity_1');

        expect(learned?.serverIdentityId).toBe('srv_secondary_identity_1');
        expect(profileListener).toHaveBeenCalledOnce();
        expect(profiles.getActiveServerSnapshot()).toBe(before);
        expect(activeListener).not.toHaveBeenCalled();
        unsubscribeActive();
        unsubscribeProfiles();
    });

    it('rejects a conflicting stable identity without rewriting the profile or its aliases', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Relay' });
        await profiles.setActiveServerId(created.id, { scope: 'device' });

        const learned = await profiles.setServerProfileIdentityForUrl('https://relay.example.test', 'srv_old_identity');
        const beforeConflict = profiles.getServerProfileById('srv_old_identity');
        const rejected = await profiles.setServerProfileIdentityForUrl('https://relay.example.test', 'srv_new_identity');

        expect(learned?.serverIdentityId).toBe('srv_old_identity');
        expect(rejected).toBeNull();
        expect(profiles.getActiveServerSnapshot().serverId).toBe('srv_old_identity');
        expect(profiles.getServerProfileById('srv_old_identity')).toEqual(beforeConflict);
        expect(profiles.getServerProfileById('srv_new_identity')).toBeNull();
        expect(profiles.resolveServerProfileScopeIdForIdentifier('srv_old_identity')).toBe('srv_old_identity');
        expect(profiles.resolveServerProfileScopeIdForIdentifier('srv_new_identity')).toBe('srv_new_identity');
        expect(profiles.areServerProfileIdentifiersEquivalent(created.id, 'srv_old_identity')).toBe(true);
        expect(profiles.areServerProfileIdentifiersEquivalent('srv_old_identity', 'srv_new_identity')).toBe(false);
        expect(profiles.getServerProfileById('srv_old_identity')?.id).toBe(created.id);
        expect(profiles.getServerProfileLegacyServerIds('srv_old_identity')).toContain(created.id);
        expect(profiles.getServerProfileLegacyServerIds('srv_old_identity')).not.toContain('srv_new_identity');
    });

    it('keeps the original portable identity authoritative after a conflicting observation', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://relay.example.test',
            name: 'Relay',
        });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_old_identity');
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_new_identity');

        expect(profiles.resolveServerProfileForPortableIdentity('srv_old_identity')).toEqual(
            expect.objectContaining({
                kind: 'resolved',
                serverIdentityId: 'srv_old_identity',
                profile: expect.objectContaining({
                    id: created.id,
                    serverIdentityId: 'srv_old_identity',
                }),
            }),
        );
        expect(profiles.resolveServerProfileForPortableIdentity('srv_new_identity')).toEqual({
            kind: 'missing',
            serverIdentityId: 'srv_new_identity',
        });
    });

    it('preserves an identityless legacy profile id as an alias when its equivalent URL profile has a stable identity', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        const now = Date.now();
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'new-profile',
            servers: {
                'old-profile': {
                    id: 'old-profile',
                    name: 'Old',
                    serverUrl: 'https://relay.example.test',
                    createdAt: now - 10,
                    updatedAt: now - 10,
                    lastUsedAt: now - 10,
                },
                'new-profile': {
                    id: 'new-profile',
                    name: 'New',
                    serverUrl: 'https://relay.example.test/',
                    serverIdentityId: 'srv_new_identity',
                    createdAt: now,
                    updatedAt: now,
                    lastUsedAt: now,
                },
            },
        }));

        const active = profiles.getActiveServerSnapshot();

        expect(active.serverId).toBe('srv_new_identity');
        expect(profiles.getServerProfileById('old-profile')?.serverIdentityId).toBe('srv_new_identity');
        expect(profiles.getServerProfileLegacyServerIds('srv_new_identity')).toEqual(
            expect.arrayContaining(['old-profile', 'new-profile']),
        );
    });

    it('dedupes conflicting legacy identities before canonical Home URLs while retaining aliases', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'new-profile',
            activeServerIdIsExplicit: true,
            servers: {
                'old-profile': { id: 'old-profile', name: 'Old', serverUrl: 'https://relay.example.test', serverIdentityId: 'srv_old_identity', personalHomeBootstrapCompleted: true, createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                'new-profile': { id: 'new-profile', name: 'New', serverUrl: 'https://relay.example.test/', serverIdentityId: 'srv_new_identity', createdAt: 2, updatedAt: 2, lastUsedAt: 2 },
            },
        }));
        expect(profiles.listServerProfiles()).toHaveLength(1);
        expect(profiles.getServerProfileById('srv_old_identity')?.serverIdentityId).toBe('srv_new_identity');
        expect(profiles.getServerProfileById('srv_new_identity')).not.toHaveProperty('personalHomeBootstrapCompleted');
        expect(profiles.getServerProfileLegacyServerIds('srv_new_identity')).toEqual(
            expect.arrayContaining(['old-profile', 'new-profile', 'srv_old_identity']),
        );
    });

    it('keeps host-derived active ids when no server identity is known', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({ serverUrl: 'https://old-server.example.test', name: 'Old Relay' });
        await profiles.setActiveServerId(created.id, { scope: 'device' });

        expect(profiles.getActiveServerId()).toBe(created.id);
        expect(profiles.getActiveServerSnapshot().serverId).toBe(created.id);
    });

    it('ignores unsafe server identity ids from server payloads', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const created = await profiles.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Relay' });
        await profiles.setActiveServerId(created.id, { scope: 'device' });

        expect(await profiles.setServerProfileIdentityForUrl('https://relay.example.test', 'relay.example.test')).toBeNull();

        expect(profiles.getActiveServerSnapshot().serverId).toBe(created.id);
        const profile = profiles.getServerProfileById(created.id);
        expect(profile?.id).toBe(created.id);
        expect(profile).not.toHaveProperty('serverIdentityId');
        expect(profile).not.toHaveProperty('legacyServerIds');
    });

    it('rejects learning an established stable identity at an unrelated URL', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const lan = await profiles.upsertServerProfile({ serverUrl: 'https://macbook.local:18829', name: 'LAN' });
        const tunnel = await profiles.upsertServerProfile({ serverUrl: 'https://public.example.test', name: 'Public' });

        expect(await profiles.setServerProfileIdentityForUrl(lan.serverUrl, 'srv_shared_identity')).not.toBeNull();
        expect(await profiles.setServerProfileIdentityForUrl(tunnel.serverUrl, 'srv_shared_identity')).toBeNull();

        const all = profiles.listServerProfiles().filter((profile) => profile.serverIdentityId === 'srv_shared_identity');
        expect(all).toHaveLength(1);
        expect(all[0]?.serverUrl).toBe(lan.serverUrl);
        expect(profiles.getServerProfileById(tunnel.id)).toMatchObject({
            id: tunnel.id,
            serverUrl: tunnel.serverUrl,
        });
        expect(profiles.getServerProfileById(tunnel.id)).not.toHaveProperty('serverIdentityId');
    });

    it('surfaces a canonicalization repair write failure without substituting seeded empty state', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'home-a',
            servers: {
                'home-a': { id: 'home-a', name: 'A', serverUrl: 'https://home.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                'home-a-duplicate': { id: 'home-a-duplicate', name: 'A duplicate', serverUrl: 'https://home.example.test/', createdAt: 2, updatedAt: 2, lastUsedAt: 2 },
            },
        }));
        const originalSet = MMKV.prototype.set;
        const repairWrite = vi.spyOn(MMKV.prototype, 'set').mockImplementation(function (this: MMKV, key, value) {
            if (key === 'server-state-v1') throw new Error('storage unavailable');
            return originalSet.call(this, key, value);
        });

        try {
            expect(profiles.listServerProfiles()).toEqual([
                expect.objectContaining({ serverUrl: 'https://home.example.test' }),
            ]);
            await expect(profiles.setActiveServerId('home-a', { scope: 'device' })).rejects.toThrow(
                'Failed to persist Home profiles',
            );
        } finally {
            repairWrite.mockRestore();
        }

        expect(profiles.listServerProfiles()).toEqual([
            expect.objectContaining({ serverUrl: 'https://home.example.test' }),
        ]);
    });

    it('does not merge conflicting Home identities merely because their canonical URLs match', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const raw = JSON.stringify({
            activeServerId: 'home-a',
            activeServerIdIsExplicit: true,
            servers: {
                'home-a': { id: 'home-a', name: 'A', serverUrl: 'https://shared.example.test', canonicalServerUrl: 'https://shared.example.test', serverIdentityId: 'srv_identity_a', source: 'manual', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                'home-b': { id: 'home-b', name: 'B', serverUrl: 'https://shared.example.test', canonicalServerUrl: 'https://shared.example.test', serverIdentityId: 'srv_identity_b', source: 'manual', createdAt: 2, updatedAt: 2, lastUsedAt: 2 },
            },
        });
        new MMKV({ id: scopedStorageId('server-profiles', scope) }).set('server-state-v1', raw);
        const identities = profiles.listServerProfiles().map((profile) => profile.serverIdentityId).filter(Boolean);
        expect(identities).toEqual(expect.arrayContaining(['srv_identity_a', 'srv_identity_b']));
    });

    it.each(['https://cloud.happier.dev', 'https://app.happier.dev'])(
        'seeds api.happier.dev on the hosted web origin %s when no preconfigured env exists',
        async (webOrigin) => {
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: 'https://api.happier.dev', webappUrl: webOrigin } }));
            const scope = randomScope();
            process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
            delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
            delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
            stubWebRuntime(webOrigin);

            const all = profiles.listServerProfiles();
            expect(all.some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(true);
            expect(all.some((p) => p.serverUrl === webOrigin)).toBe(false);
            expect(profiles.getActiveServerUrl()).toBe('https://api.happier.dev');
            expect(profiles.getActiveServerSnapshot().isSelectionExplicit).toBe(false);
        },
    );

    it('never treats the desktop webview origin as a relay', async () => {
        // The desktop app's page is its own bundle (http://tauri.localhost on Windows, the Metro
        // devUrl in `tauri dev`), not a relay: it must neither seed a profile nor become the local
        // relay that desktop setup hands the CLI as `--local-server-url`.
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        stubWebRuntime('http://tauri.localhost');
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => null });

        const created = await profiles.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Relay' });
        await profiles.setActiveServerId(created.id, { scope: 'device' });

        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'http://tauri.localhost')).toBe(false);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverUrl: 'https://relay.example.test',
            activeLocalRelayUrl: null,
        });
    });

    it('does not seed a same-origin server profile when EXPO_PUBLIC_HAPPY_SERVER_URL is set', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'https://configured.example.test';
        delete process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS;
        stubWebRuntime('https://selfhost.example.test');

        const all = profiles.listServerProfiles();
        expect(all.some((p) => p.serverUrl === 'https://configured.example.test')).toBe(true);
        expect(all.some((p) => p.serverUrl === 'https://selfhost.example.test')).toBe(false);
    });

    it('derives deterministic filesystem-safe ids from server URLs', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const one = await profiles.upsertServerProfile({
            serverUrl: 'https://Example.COM:8443/',
            name: 'Existing',
        });
        const two = await profiles.upsertServerProfile({
            serverUrl: 'https://example.com:8443',
            name: 'Replacement',
        });

        expect(one.id).toBe(two.id);
        expect(two.createdAt).toBe(one.createdAt);
        expect(two.name).toBe('Existing');
        expect(profiles.listServerProfiles().filter((profile) => profile.id === one.id)).toHaveLength(1);
        expect(one.id).toMatch(/^[a-z0-9._-]+$/);
    });

    it('seeds a preconfigured server from EXPO_PUBLIC_HAPPY_SERVER_URL ahead of the generic alias', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        process.env.EXPO_PUBLIC_SERVER_URL = 'https://legacy-generic.example.test';
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://localhost:3999';

        const all = profiles.listServerProfiles();

        expect(all.some((p) => p.serverUrl === 'http://localhost:3999')).toBe(true);
        expect(all.some((p) => p.serverUrl === 'https://legacy-generic.example.test')).toBe(false);
        expect(profiles.getActiveServerUrl()).toBe('http://localhost:3999');
    });

    it('preserves the stack-env server profile id when rewriting a private IP URL to a loopback hostname on web', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
        delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        delete process.env.EXPO_PUBLIC_SERVER_URL;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://172.20.10.4:53288';
        stubWebRuntime('http://happier-dev.localhost:19364');

        const all = profiles.listServerProfiles();

        expect(all.some((p) => p.id === '172.20.10.4-53288' && p.serverUrl === 'http://happier-dev.localhost:53288')).toBe(true);
        expect(profiles.getActiveServerUrl()).toBe('http://happier-dev.localhost:53288');
    });

    it('updates an existing stack-env server profile URL without changing its id when the web loopback hostname changes', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
        delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        delete process.env.EXPO_PUBLIC_SERVER_URL;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://172.20.10.4:53288';

        stubWebRuntime('http://172.20.10.4:19364');
        expect(profiles.listServerProfiles().some((p) => p.id === '172.20.10.4-53288' && p.serverUrl === 'http://172.20.10.4:53288')).toBe(true);

        stubWebRuntime('http://happier-dev.localhost:19364');
        profiles.resetServerProfilesRuntimeForTests();
        const all = profiles.listServerProfiles();

        expect(all.filter((p) => p.id.startsWith('172.20.10.4-53288')).length).toBe(1);
        expect(all.some((p) => p.id === '172.20.10.4-53288' && p.serverUrl === 'http://happier-dev.localhost:53288')).toBe(true);
        expect(profiles.getActiveServerUrl()).toBe('http://happier-dev.localhost:53288');
    });

    it('seeds from EXPO_PUBLIC_HAPPIER_SERVER_URL and prefers it over legacy aliases', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = 'https://canonical.example.test';
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'https://legacy-happy.example.test';
        process.env.EXPO_PUBLIC_SERVER_URL = 'https://legacy-generic.example.test';

        const all = profiles.listServerProfiles();

        expect(all.some((p) => p.serverUrl === 'https://canonical.example.test')).toBe(true);
        expect(all.some((p) => p.serverUrl === 'https://legacy-happy.example.test')).toBe(false);
        expect(all.some((p) => p.serverUrl === 'https://legacy-generic.example.test')).toBe(false);
        expect(profiles.getActiveServerUrl()).toBe('https://canonical.example.test');
    });

    it('uses EXPO_PUBLIC_SERVER_URL as a final alias when canonical and happy aliases are unset', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        process.env.EXPO_PUBLIC_SERVER_URL = 'https://legacy-generic.example.test';

        const all = profiles.listServerProfiles();

        expect(all.some((p) => p.serverUrl === 'https://legacy-generic.example.test')).toBe(true);
        expect(profiles.getActiveServerUrl()).toBe('https://legacy-generic.example.test');
    });

    it('seeds multiple preconfigured servers from EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS = JSON.stringify([
            { name: 'Local 3013', url: 'http://localhost:3013' },
            { name: 'Cloud Alt', url: 'https://api.happier.dev' },
        ]);

        const all = profiles.listServerProfiles();

        expect(all.some((p) => p.serverUrl === 'http://localhost:3013')).toBe(true);
        expect(all.some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(true);
    });

    it('treats a remote URL added manually as a normal removable profile', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const remote = await profiles.upsertServerProfile({ serverUrl: 'https://api.happier.dev', name: 'remote-manual' });
        expect(profiles.listServerProfiles().some((p) => p.id === remote.id)).toBe(true);
        await expect(profiles.removeServerProfile(remote.id)).resolves.toBeUndefined();
        expect(profiles.listServerProfiles().some((p) => p.id === remote.id)).toBe(false);
    });

    it('reports durable profile removal failure instead of publishing a memory-only success', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const remote = await profiles.upsertServerProfile({
            serverUrl: 'https://persistence-failure.example.test',
            name: 'Persistence failure',
        });
        const originalSet = MMKV.prototype.set;
        const persistedStateWrite = vi.spyOn(MMKV.prototype, 'set').mockImplementation(function (this: MMKV, key, value) {
            if (key === 'server-state-v1') throw new Error('storage unavailable');
            return originalSet.call(this, key, value);
        });

        try {
            await expect(profiles.removeServerProfile(remote.id)).rejects.toThrow('Failed to persist Home profiles');
        } finally {
            persistedStateWrite.mockRestore();
        }

        expect(profiles.getServerProfileById(remote.id)).not.toBeNull();
    });

    it.each([false, true])('resets fixture caches while preserving live-owner generations only on opt-in (%s)', async preserveGenerations => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const previous = await profiles.upsertServerProfile({ serverUrl: 'https://before-reset.example.test' });
        await profiles.setActiveServerId(previous.id);
        const readGenerations = () => ({
            active: profiles.getActiveServerSnapshot().generation,
            runtime: profiles.captureActiveServerRuntimeTarget().generation,
            profiles: profiles.getServerProfilesGeneration(),
        });
        const before = readGenerations();
        expect(Object.values(before).every(generation => generation > 0)).toBe(true);
        const listener = vi.fn();
        profiles.subscribeServerProfiles(listener);

        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations });

        expect(profiles.getServerProfileById(previous.id)).toBeNull();
        const after = readGenerations();
        expect(after).toEqual(preserveGenerations ? before : { active: 0, runtime: 0, profiles: 0 });
        const next = await profiles.upsertServerProfile({ serverUrl: 'https://after-reset.example.test' });
        await profiles.setActiveServerId(next.id);
        const advanced = readGenerations();
        expect(advanced.active).toBeGreaterThan(after.active);
        expect(advanced.runtime).toBeGreaterThan(after.runtime);
        expect(advanced.profiles).toBeGreaterThan(after.profiles);
        expect(listener).not.toHaveBeenCalled();
    });

    it('does not bump server profiles generation when reading an existing Happier Cloud profile', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: 'https://api.happier.dev' } }));
        const configured = await importSeparateInstance();
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const before = configured.getServerProfilesGeneration();

        await configured.getOrCreateHappierCloudServerProfile();
        const afterCreate = configured.getServerProfilesGeneration();

        await configured.getOrCreateHappierCloudServerProfile();
        const afterRead = configured.getServerProfilesGeneration();

        expect(afterCreate).toBeGreaterThanOrEqual(before);
        expect(afterRead).toBe(afterCreate);
    });

    it.each([undefined, 'dev'])('treats a happier-*.localhost web origin as stack context when EXPO_PUBLIC_HAPPY_SERVER_CONTEXT is %s', async (serverContext) => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        if (serverContext === undefined) delete process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
        else process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = serverContext;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;

        stubWebRuntime('http://happier-qa-agent-2.localhost:8085');

        const all = profiles.listServerProfiles();
        expect(all.some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);
    });

    it('does not let an unknown EXPO_PUBLIC_HAPPY_SERVER_CONTEXT disable localhost stack inference', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'custom-env';
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://localhost:3013';

        stubWebRuntime('http://happier-qa-agent-2.localhost:8085');

        const seeded = profiles.listServerProfiles().find((p) => p.serverUrl === 'http://localhost:3013');
        expect(seeded?.source).toBe('stack-env');
    });

    it('does not re-seed removed preconfigured servers after initial load', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS = JSON.stringify([
            { name: 'Cloud Embedded', url: 'https://api.happier.dev' },
        ]);

        const seeded = profiles.listServerProfiles().find((p) => p.serverUrl === 'https://api.happier.dev');
        expect(seeded).toBeTruthy();

        await profiles.removeServerProfile(seeded!.id);
        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);

        expect(profiles.getActiveServerUrl()).toBe('');
        expect(profiles.getResetToDefaultServerId()).toBeNull();
        expect(profiles.listServerProfiles().some((p) => p.serverUrl === 'https://api.happier.dev')).toBe(false);
    });

    it('dedupes localhost and 127.0.0.1 loopback URLs into one profile without rewriting the stored host form', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const first = await profiles.upsertServerProfile({ serverUrl: 'http://localhost:3012', name: 'local-a' });
        const second = await profiles.upsertServerProfile({ serverUrl: 'http://127.0.0.1:3012', name: 'local-b' });

        expect(second.id).toBe(first.id);
        expect(second.name).toBe('local-a');
        expect(second.serverUrl).toBe('http://localhost:3012');
        expect(profiles.listServerProfiles().filter((p) => p.id === first.id)).toHaveLength(1);
    });

    it('dedupes equivalent URLs that differ only by query/hash and stores canonical URL', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;

        const first = await profiles.upsertServerProfile({
            serverUrl: 'https://admin:secret@example.com:8443/path/?token=abc#frag',
            name: 'Query Hash Server',
        });
        const second = await profiles.upsertServerProfile({
            serverUrl: 'https://admin:secret@example.com:8443/path',
            name: 'Canonical Server',
        });

        expect(second.id).toBe(first.id);
        expect(second.serverUrl).toBe('https://example.com:8443/path');
        expect(profiles.listServerProfiles().filter((p) => p.id === first.id)).toHaveLength(1);
    });

    it('reset-to-default targets the stack env server in stack context', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://localhost:3013';

        const other = await profiles.upsertServerProfile({ serverUrl: 'http://localhost:3012', name: 'other' });
        await profiles.setActiveServerId(other.id, { scope: 'device' });

        const resetId = profiles.getResetToDefaultServerId();
        expect(resetId).toBeTruthy();

        await profiles.setActiveServerId(resetId!, { scope: 'device' });
        expect(profiles.getActiveServerUrl()).toBe('http://localhost:3013');
    });

    it('reset-to-default targets the seeded cloud profile outside stack context when no preconfigured env exists', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: 'https://api.happier.dev' } }));
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;

        const cloud = profiles.listServerProfiles().find((p) => p.serverUrl === 'https://api.happier.dev');
        expect(cloud).toBeTruthy();

        const one = await profiles.upsertServerProfile({ serverUrl: 'https://one.example.test', name: 'one' });
        const two = await profiles.upsertServerProfile({ serverUrl: 'https://two.example.test', name: 'two' });
        await profiles.setActiveServerId(two.id, { scope: 'device' });
        expect(profiles.getResetToDefaultServerId()).toBe(cloud!.id);
    });

    it('seeds the stack env server profile on load in stack context', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://localhost:3013';

        const all = profiles.listServerProfiles();
        expect(all.some((p) => p.serverUrl === 'http://localhost:3013')).toBe(true);
        expect(profiles.getActiveServerUrl()).toBe('http://localhost:3013');
    });

    it('does not throw when setting active server id to an unknown value (ignores request)', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://localhost:3013';

        const other = await profiles.upsertServerProfile({ serverUrl: 'http://localhost:3012', name: 'other' });
        await profiles.setActiveServerId(other.id, { scope: 'device' });

        await expect(profiles.setActiveServerId('missing', { scope: 'device' })).resolves.toBeUndefined();
        expect(profiles.getActiveServerUrl()).toBe('http://localhost:3012');
    });
});
