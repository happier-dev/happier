import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthEntryProjectionV1 } from '@happier-dev/protocol/auth/entry';

import { View } from 'react-native';

import { createDeferred, createRootLayoutFeaturesResponse, renderScreen } from '@/dev/testkit';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { profileDefaults, type Profile } from '@/sync/domains/profiles/profile';
import { installAccountCommonModuleMocks } from './accountTestHelpers';
import { ProviderIdentityItems, resetProviderCatalogForTests } from './ProviderIdentityItems';

installAccountCommonModuleMocks();
// Images are a native rendering boundary; the catalog, transport, registry and rows stay real.
vi.mock('expo-image', () => ({ Image: 'Image' }));

const entryResponse = (...providerIds: string[]) => Response.json({
    v: 1,
    state: 'ready',
    scope: { kind: 'home' },
    actions: providerIds.map((providerId) => ({
        kind: 'authenticate',
        methodId: providerId,
        action: 'connect',
        mode: 'keyed',
        origin: 'home',
        presentation: { displayName: providerId },
    })),
    autoRedirect: null,
} satisfies AuthEntryProjectionV1);

describe('ProviderIdentityItems catalog recovery', () => {
    let readEntry: () => Promise<Response>;
    let features: ReturnType<typeof createRootLayoutFeaturesResponse>;
    let homeId: string;

    beforeEach(async () => {
        resetProviderCatalogForTests();
        readEntry = async () => entryResponse('workforce');
        features = createRootLayoutFeaturesResponse();
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            if (url.endsWith('/v1/auth/entry')) return await readEntry();
            if (url.includes('/v1/features')) return Response.json(features);
            return new Response(null, { status: 404 });
        }));
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const home = await upsertAndActivateServer({ serverUrl: 'https://catalog-home-a.example.test', name: 'Home A' });
        homeId = home.id;
    });

    afterEach(() => vi.unstubAllGlobals());

    async function renderIdentities(profile: Profile = profileDefaults) {
        return await renderScreen(<ProviderIdentityItems
            profile={profile}
            credentials={null}
            applyProfile={() => {}}
            returnTo="/settings/account/security"
        />);
    }

    async function refreshHome() {
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        // Re-selecting the same device Home is a no-op. Tab selection publishes a fresh Home generation.
        await act(async () => { await setActiveServer({ serverId: homeId, scope: 'tab' }); });
    }

    it('retains an eligible provider through a failed refresh and recovers through Retry', async () => {
        const screen = await renderIdentities();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull());

        readEntry = async () => new Response(null, { status: 503 });
        await refreshHome();

        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).not.toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull();
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')?.props.accessibilityState?.disabled).not.toBe(true);

        const retry = createDeferred<Response>();
        readEntry = () => retry.promise;
        await screen.pressByTestIdAsync('settings-account-identity-catalog-retry');
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull();
        expect(screen.findHostByTestId('settings-account-identity-catalog-retry')?.props.accessibilityState?.disabled).toBe(true);

        await act(async () => { retry.resolve(entryResponse('replacement')); });
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-replacement-connect')).not.toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).toBeNull();
        expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).toBeNull();
    });

    // TH-VISUAL-FIX-23 D1: a catalog connection draws the provider mark its icon hint names, from the one
    // presentation owner Welcome uses; a hint the app ships no mark for draws the generic sign-in mark, never nothing.
    it.each([
        ['github', 'github-logo'],
        ['northwind-sso', 'sign-in'],
    ] as const)('draws a registry mark for a catalog connection hinted %s', async (iconHint, expected) => {
        readEntry = async () => Response.json({
            v: 1,
            state: 'ready',
            scope: { kind: 'home' },
            actions: [{
                kind: 'authenticate', methodId: 'northwind-github', action: 'connect', mode: 'keyed', origin: 'home',
                presentation: { displayName: 'Northwind GitHub', iconHint },
            }],
            autoRedirect: null,
        } satisfies AuthEntryProjectionV1);
        const { Icon } = await import('@/components/ui/icons/Icon');
        const { asIconName } = await import('@/components/ui/icons/asIconName');
        const screen = await renderIdentities();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-northwind-github-connect')).not.toBeNull());
        const marks = screen.findAllByType(Icon).map((node) => String(node.props.name));
        expect(marks).toContain(expected);
        for (const mark of marks) expect(asIconName(mark)).toBe(mark);
    });

    it('exposes initial failure and retries the same Home without inventing provider availability', async () => {
        readEntry = async () => { throw new TypeError('Network unavailable'); };
        const screen = await renderIdentities();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).not.toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).toBeNull();

        readEntry = async () => entryResponse('workforce');
        await screen.pressByTestIdAsync('settings-account-identity-catalog-retry');
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull());
    });

    it('clears the previous Home catalog while the next Home is loading', async () => {
        const screen = await renderIdentities();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull());
        const nextHome = createDeferred<Response>();
        readEntry = () => nextHome.promise;
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await act(async () => {
            await upsertAndActivateServer({ serverUrl: 'https://catalog-home-b.example.test', name: 'Home B' });
        });
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).toBeNull();
        await act(async () => { nextHome.resolve(new Response(null, { status: 503 })); });
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).not.toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).toBeNull();
    });

    it('holds the connections line while the catalog loads on a Home that released no method list, and the failure takes that same line', async () => {
        const first = createDeferred<Response>();
        readEntry = () => first.promise;
        // A Home whose features name no structured methods: only its live entry can say what connects.
        const { methods: _released, ...legacyAuth } = features.capabilities.auth;
        features = { ...features, capabilities: { ...features.capabilities, auth: legacyAuth } } as typeof features;
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://catalog-home-legacy.example.test', name: 'Home L' });
        const screen = await renderIdentities();
        // Nothing is inserted later: the row the connections will occupy is reserved while they load.
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-catalog')).not.toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-catalog')?.props.accessibilityRole).toBe('progressbar');
        await act(async () => { first.resolve(new Response(null, { status: 503 })); });
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).not.toBeNull());
        // The failure replaced the reserved row rather than being added beside it.
        expect(screen.findHostByTestId('settings-account-identity-catalog-skeleton:0')).toBeNull();
    });

    it('keeps the explicit legacy classification and linked identity controls during a transient failure', async () => {
        readEntry = async () => new Response(null, { status: 404 });
        const screen = await renderIdentities({
            ...profileDefaults,
            linkedProviders: [{
                id: 'github', login: 'alice', displayName: 'Alice', avatarUrl: null,
                profileUrl: null, showOnProfile: true,
            }],
        });
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-github-disconnect')).not.toBeNull());
        readEntry = async () => new Response(null, { status: 503 });
        await refreshHome();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).not.toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-github-disconnect')).not.toBeNull();
    });

    it('replaces retained provider choices when the Home authoritatively reports no available entry', async () => {
        const screen = await renderIdentities();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull());
        readEntry = async () => Response.json({
            v: 1, state: 'unavailable', scope: { kind: 'home' },
            reason: 'entry_not_available', autoRedirect: null,
        } satisfies AuthEntryProjectionV1);
        await refreshHome();
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).toBeNull());
        expect(screen.findHostByTestId('settings-account-identity-catalog-retry')).not.toBeNull();
    });
});

// Account sign-in rows while the Home's live entry is read (TH-VISUAL-FIX-19): only the live entry says which
// connections the Home offers, so nothing is drawn from the released features that the entry may remove, and a
// return visit starts from the Home's last settled live answer instead of a skeleton.
describe('ProviderIdentityItems while the live entry is read', () => {
    let methods: unknown[];
    let entry: ReturnType<typeof createDeferred<Response>>;

    beforeEach(async () => {
        resetProviderCatalogForTests();
        entry = createDeferred<Response>();
        const features = () => createRootLayoutFeaturesResponse({ capabilities: { auth: { methods: methods as never } } });
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            if (url.endsWith('/v1/auth/entry')) return await entry.promise;
            if (url.includes('/v1/features')) return Response.json(features());
            return new Response(null, { status: 404 });
        }));
    });

    afterEach(() => vi.unstubAllGlobals());

    async function activateHome(serverUrl: string) {
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl, name: 'Northwind Home' });
        // The page opens after the Home's features were read, as in the app.
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await getServerFeaturesSnapshot();
    }

    async function renderSection() {
        // The Recovery key row follows the connections in the Account sign-in section.
        return await renderScreen(<>
            <ProviderIdentityItems
                profile={profileDefaults}
                credentials={null}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />
            <View testID="recovery-key-row" />
        </>);
    }

    const rowsAbove = (screen: Awaited<ReturnType<typeof renderSection>>) => {
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        return ids.slice(0, ids.indexOf('recovery-key-row')).filter((id) => id.startsWith('settings-account-identity-'));
    };

    it('reserves no line when the Home offers no sign-in to connect', async () => {
        methods = [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }];
        await activateHome('https://reserve-none.example.test');
        const screen = await renderSection();
        expect(screen.findHostByTestId('settings-account-identity-catalog')).toBeNull();
        await act(async () => { entry.resolve(Response.json({
            v: 1, state: 'ready', scope: { kind: 'home' }, actions: [], autoRedirect: null,
        } satisfies AuthEntryProjectionV1)); });
        expect(screen.findHostByTestId('settings-account-identity-catalog')).toBeNull();
    });

    // TH-OWNER-UI-1123 (owner 2026-11-23): on a first visit the advertised connections hold unlabelled lines, so
    // the usual Home moves nothing when the live entry lands. A placeholder never names its method: the entry may
    // still omit it.
    const reservedLines = (screen: Awaited<ReturnType<typeof renderSection>>) => rowsAbove(screen)
        .filter((id) => /^settings-account-identity-reserve-skeleton:\d+$/.test(id));
    // One id per drawn line above Recovery key: a reserved line, or a connection's own control.
    const lineIds = (screen: Awaited<ReturnType<typeof renderSection>>) => {
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        return ids.filter((id) => id === 'recovery-key-row'
            || /^settings-account-identity-reserve-skeleton:\d+$/.test(id)
            || /^settings-account-identity-[^:]+-(connect|disconnect)$/.test(id));
    };
    const renderedText = (screen: Awaited<ReturnType<typeof renderSection>>) => JSON.stringify(screen.tree.toJSON());
    const advertise = (...ids: string[]) => [
        { id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] },
        ...ids.map((id) => ({ id, actions: [{ id: 'connect', enabled: true, mode: 'keyed' }] })),
    ];
    const liveEntry = (...ids: string[]) => Response.json({
        v: 1,
        state: 'ready',
        scope: { kind: 'home' },
        actions: ids.map((methodId) => ({
            kind: 'authenticate' as const, methodId, action: 'connect' as const, mode: 'keyed' as const,
            origin: 'home' as const, presentation: { displayName: methodId },
        })),
        autoRedirect: null,
    } satisfies AuthEntryProjectionV1);

    it('reserves one unlabelled line per advertised connection on a first visit, naming no method', async () => {
        methods = advertise('github', 'gitlab');
        await activateHome('https://first-visit-reserve.example.test');
        const screen = await renderSection();
        expect(reservedLines(screen)).toHaveLength(2);
        for (const id of collectRenderedTestIds(screen.tree.toJSON())) {
            expect(id).not.toMatch(/github|gitlab/i);
        }
        expect(renderedText(screen)).not.toMatch(/github|gitlab/i);
    });

    it('replaces the reserved lines in place when the live entry offers the same connections', async () => {
        methods = advertise('github');
        await activateHome('https://first-visit-equal.example.test');
        const screen = await renderSection();
        const before = lineIds(screen).indexOf('recovery-key-row');
        expect(before).toBe(1);
        await act(async () => { entry.resolve(liveEntry('github')); });
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-account-identity-github-connect')).not.toBeNull());
        expect(reservedLines(screen)).toEqual([]);
        expect(lineIds(screen).indexOf('recovery-key-row')).toBe(before);
    });

    it('collapses the reserved line of a connection the live entry omits, and never draws that connection', async () => {
        methods = advertise('github');
        await activateHome('https://features-ahead.example.test');
        const screen = await renderSection();
        expect(reservedLines(screen)).toHaveLength(1);
        expect(screen.findHostByTestId('settings-account-identity-github-connect')).toBeNull();
        await act(async () => { entry.resolve(liveEntry()); });
        expect(reservedLines(screen)).toEqual([]);
        expect(screen.findHostByTestId('settings-account-identity-github-connect')).toBeNull();
    });

    it('reserves nothing on a return visit, which draws the last settled connections at once', async () => {
        methods = advertise('github');
        await activateHome('https://return-visit-reserve.example.test');
        const firstVisit = await renderSection();
        await act(async () => { entry.resolve(liveEntry('github')); });
        await vi.waitFor(() => expect(firstVisit.findHostByTestId('settings-account-identity-github-connect')).not.toBeNull());
        await firstVisit.unmount();

        entry = createDeferred<Response>();
        const returnVisit = await renderSection();
        expect(reservedLines(returnVisit)).toEqual([]);
        expect(returnVisit.findHostByTestId('settings-account-identity-github-connect')).not.toBeNull();
    });

    it('starts a return visit from the Home\'s last settled live answer, with no skeleton', async () => {
        methods = [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }];
        await activateHome('https://return-visit.example.test');
        const firstVisit = await renderSection();
        await act(async () => { entry.resolve(entryResponse('workforce')); });
        await vi.waitFor(() => expect(firstVisit.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull());
        const settled = rowsAbove(firstVisit);
        await firstVisit.unmount();

        // Back on the page: the live entry is read again and has not answered yet.
        entry = createDeferred<Response>();
        const returnVisit = await renderSection();
        expect(rowsAbove(returnVisit)).toEqual(settled);
        expect(returnVisit.findHostByTestId('settings-account-identity-catalog')).toBeNull();
        await act(async () => { entry.resolve(entryResponse('workforce')); });
        expect(rowsAbove(returnVisit)).toEqual(settled);
    });
});

it('reuses an unchanged signed-in catalog and refreshes it after a Home governance change while closed', async () => {
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

    resetProviderCatalogForTests();
    const accountId = 'catalog-owner';
    const profile = { ...profileDefaults, id: accountId };
    const catalogReads: Array<string | null> = [];
    let newCatalog: ReturnType<typeof createDeferred<Response>> | undefined;
    const restored = await restoreServerAccountForTest({
        serverUrl: 'https://signed-catalog-home.example.test',
        accountId,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/auth/entry') {
                catalogReads.push(new Headers(init?.headers).get('Authorization'));
                return newCatalog ? await newCatalog.promise : entryResponse('workforce');
            }
            if (path.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/profile') return Response.json(profile);
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const mount = () => renderScreen(<ProviderIdentityItems
        profile={profile}
        credentials={restored.credentials}
        applyProfile={() => {}}
        returnTo="/settings/account"
    />);
    let screen: Awaited<ReturnType<typeof mount>> | undefined;

    try {
        screen = await mount();
        await vi.waitFor(() => expect(screen?.findHostByTestId('settings-account-identity-workforce-connect')).toBeTruthy());
        expect(catalogReads).toEqual([`Bearer ${restored.credentials.token}`]);
        await screen.unmount();
        screen = undefined;

        await act(async () => {
            publishHomeAccountChange(restored.serverId, ['unrelated-account-row'], { changeKinds: ['account'], feedPageConsumed: true });
        });
        screen = await mount();
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull();
        expect(catalogReads).toHaveLength(1);
        await screen.unmount();
        screen = undefined;

        newCatalog = createDeferred<Response>();
        await act(async () => {
            publishHomeAccountChange(restored.serverId, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                changeKinds: ['account'], feedPageConsumed: true,
            });
        });
        expect(catalogReads).toHaveLength(1);

        screen = await mount();
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull();
        expect(screen.findHostByTestId('settings-account-identity-catalog')).toBeNull();
        await vi.waitFor(() => expect(catalogReads).toHaveLength(2));
        await act(async () => { newCatalog?.resolve(entryResponse('workforce', 'newly-enabled')); });
        await vi.waitFor(() => expect(screen?.findHostByTestId('settings-account-identity-newly-enabled-connect')).toBeTruthy());
        expect(screen.findHostByTestId('settings-account-identity-workforce-connect')).not.toBeNull();
        expect(catalogReads).toEqual(Array(2).fill(`Bearer ${restored.credentials.token}`));

        newCatalog = createDeferred<Response>();
        await act(async () => {
            publishHomeAccountChange(restored.serverId, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                changeKinds: ['account'], feedPageConsumed: true,
            });
        });
        await vi.waitFor(() => expect(catalogReads).toHaveLength(3));
        expect(screen.findHostByTestId('settings-account-identity-newly-enabled-connect')).not.toBeNull();
        await act(async () => { newCatalog?.resolve(entryResponse('workforce')); });
        await vi.waitFor(() => expect(screen?.findHostByTestId('settings-account-identity-newly-enabled-connect')).toBeNull());
    } finally {
        await screen?.unmount();
        await restored.dispose();
        resetProviderCatalogForTests();
    }
});
