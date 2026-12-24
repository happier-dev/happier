import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { parseThemeProfileDocument, type ThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { ThemeActionOutputSchemas, type ThemeActionId, type ThemeActionInput, type ThemeActionOutput } from '@happier-dev/protocol/actions/themeActionFamily';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import type { CommunityIndexPublishInputV1, CommunityIndexRepublishInputV1 } from '@happier-dev/protocol/registries/communityIndexV1';

import { listArtifactsViaApi } from '../../src/testkit/artifactApi';
import { createPqEnrolledTestAccount } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

type UiActionClientModule = typeof import('@happier-tests/ui-action-client');
type StoreScope = ReturnType<UiActionClientModule['captureServerCredentialAccountScopeLifetime']>['scope'];
type StorePublication = Readonly<{ payload: CommunityIndexPublishInputV1['payload'] & Readonly<{ version: string }> }>;
type StoreDestination = Readonly<{ kind: string; id: string }>;
type PublishResult = Readonly<{ ok: true; value: Readonly<{ slug: string; version: string }> }> | Readonly<{ ok: false; code: string }>;
// The App keeps its own compiler alias program; only this structural port crosses it.
const freezePath = '../../../../apps/ui/sources/components/store/publish/freezeArtifactForStore';
const publicationPath = '../../../../apps/ui/sources/components/store/publish/storePublication';
const publisherPath = '../../../../apps/ui/sources/sync/api/communityIndex/apiCommunityIndexPublisher';
const registrySourcesPath = '../../../../apps/ui/sources/registries/appRegistrySources';
const activeScopePath = '../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope';
const serverProfilesPath = '../../../../apps/ui/sources/sync/domains/server/serverProfiles';

type UiClient = Awaited<ReturnType<typeof import('@happier-tests/ui-action-client').connectUiSignedInActionClient>>;

async function executeTheme<T extends ThemeActionId>(client: UiClient, action: T, input: ThemeActionInput<T>): Promise<ThemeActionOutput<T>> {
    const result = await client.execute(action, input, {
        surface: 'ui', authority: 'present_user', serverId: client.serverId, actionCaller: { kind: 'host' },
    });
    if (!result.ok) throw new Error(`${action} failed: ${result.errorCode}`);
    return ThemeActionOutputSchemas[action].parse(result.result) as ThemeActionOutput<T>;
}

function theme(name: string): ThemeProfileDocument {
    const document = parseThemeProfileDocument({ schemaVersion: 2, id: randomUUID(), name, assetAppearance: 'dark',
        createdAt: '2026-12-17', updatedAt: '2026-12-17', base: { light: 'light', dark: 'dark' },
        overrides: { light: {}, dark: {} } });
    if (!document.ok) throw new Error('Invalid authored Theme fixture');
    return document.document;
}

it('keeps the exact published Theme in a different E2EE Account and opens it after reconnect', async () => {
    const { freezeArtifactForStore } = await import(freezePath) as {
        freezeArtifactForStore(scope: StoreScope, artifactId: string, signal: AbortSignal): Promise<Readonly<{ publication: StorePublication }> | null>;
    };
    const { buildStorePublishInput } = await import(publicationPath) as {
        buildStorePublishInput(draft: Readonly<{ title: string; summary: string; description: string; tags: string;
            licence: 'cc0'; customLicence: string; byline: string }>, publication: StorePublication): CommunityIndexPublishInputV1 | null;
    };
    const { publishCommunityListingToDestination, publishCommunityListingVersionToDestination, resolveStorePublishDestinations } =
        await import(publisherPath) as {
            resolveStorePublishDestinations(input: Readonly<{ scope: StoreScope; homeCommunityIndexEnabled: boolean;
                cloudCommunityPublishEnabled: boolean; homeLabel: string; accountServiceLabel: string }>): readonly StoreDestination[];
            publishCommunityListingToDestination(destination: StoreDestination, input: CommunityIndexPublishInputV1, signal: AbortSignal): Promise<PublishResult>;
            publishCommunityListingVersionToDestination(destination: StoreDestination, slug: string,
                input: CommunityIndexRepublishInputV1, signal: AbortSignal): Promise<PublishResult>;
        };
    const { APP_HAPPIER_COMMUNITY_SOURCE } = await import(registrySourcesPath) as { APP_HAPPIER_COMMUNITY_SOURCE: Readonly<{ url: string }> };
    const { getActiveServerAccountScope } = await import(activeScopePath) as { getActiveServerAccountScope(): StoreScope | null };
    const { getServerProfileById } = await import(serverProfilesPath) as {
        getServerProfileById(id: string): Readonly<{ serverIdentityId?: string | null }> | null;
    };
    const nativeModule = 'react-native';
    const { Platform } = await import(nativeModule) as { Platform: { OS: string } };
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    onTestFinished(() => {
        if (platform) Object.defineProperty(Platform, 'OS', platform);
    });
    const server = await startServerLight({ testDir: run.testDir('community-theme-publication'), dbProvider: 'sqlite', extraEnv: {
        HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true', HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
    } });
    let client: UiClient | undefined;
    async function disconnect() {
        await client?.close();
        client = undefined;
    }
    onTestFinished(async () => {
        try { await disconnect(); } finally { await server.stop(); }
    });

    const features = await fetchJson<unknown>(new URL('/v1/features', server.baseUrl).href);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('The disposable Home did not advertise its identity');
    const { auth: publisher } = await createPqEnrolledTestAccount(server.baseUrl, homeId);
    const { auth: recipient } = await createPqEnrolledTestAccount(server.baseUrl, homeId);
    onTestFinished(() => {
        for (const account of [publisher, recipient]) {
            account.accountSigningSeed.fill(0);
            account.accountMachineKey.fill(0);
        }
    });
    const { captureServerCredentialAccountScopeLifetime, connectUiSignedInActionClient,
        resolveServerCredentialAccountScope } = await import('@happier-tests/ui-action-client');
    const connect = async (accountSecret: Uint8Array) => {
        const signedIn = await connectUiSignedInActionClient({ serverUrl: server.baseUrl, accountSecret });
        client = signedIn;
        expect(getServerProfileById(signedIn.serverId)?.serverIdentityId).toBe(homeId);
        // The mounted Store joins this credential producer through useInstalledScope.
        const resolution = await resolveServerCredentialAccountScope(signedIn.serverId);
        if (resolution.kind !== 'bound') throw new Error(`Store Account binding failed: ${resolution.kind}`);
        const lifetime = captureServerCredentialAccountScopeLifetime(resolution);
        expect(lifetime.scope.accountId).toBe(getActiveServerAccountScope()?.accountId);
        expect(lifetime.isCurrent()).toBe(true);
        return signedIn;
    };
    const publisherClient = await connect(publisher.accountSigningSeed);
    const publisherScope = getActiveServerAccountScope();
    if (!publisherScope) throw new Error('Publisher Account is not ready');
    const [destination] = resolveStorePublishDestinations({ scope: publisherScope, homeCommunityIndexEnabled: true,
        cloudCommunityPublishEnabled: false, homeLabel: 'Test Home', accountServiceLabel: '' });
    if (!destination) throw new Error('The test Home has no Community Index destination');

    const first = await executeTheme(publisherClient, THEME_ACTION_IDS.save, { document: theme('Original ink') });
    const ref = first.entry.reference;
    if (ref.kind !== 'artifact') throw new Error('Theme save returned no Artifact');
    const signal = new AbortController().signal;
    const original = await freezeArtifactForStore(publisherScope, ref.id, signal);
    if (!original) throw new Error('Could not freeze the original saved Theme');
    const input = buildStorePublishInput({ title: 'Published Ink', summary: '', description: '', tags: '',
        licence: 'cc0', customLicence: '', byline: 'Test publisher' }, original.publication);
    if (!input) throw new Error('Could not build the reviewed publication');
    const published = await publishCommunityListingToDestination(destination, input, signal);
    if (!published.ok) throw new Error(`Original publication failed: ${published.code}`);

    await executeTheme(publisherClient, THEME_ACTION_IDS.save, { ref, document: theme('New ink') });
    const edited = await freezeArtifactForStore(publisherScope, ref.id, signal);
    if (!edited) throw new Error('Could not freeze the revised saved Theme');
    const updated = await publishCommunityListingVersionToDestination(destination, published.value.slug, {
        version: edited.publication.payload.version, payload: edited.publication.payload,
    }, signal);
    if (!updated.ok) throw new Error(`Revised publication failed: ${updated.code}`);
    expect(updated.value.version).not.toBe(published.value.version);
    await disconnect();

    // Route the built-in catalog address to the real disposable Index. Its HTTP replies still come from Home.
    const realFetch = globalThis.fetch;
    const communityOrigin = new URL(APP_HAPPIER_COMMUNITY_SOURCE.url).origin;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation((request, init) => {
        const address = new URL(request instanceof Request ? request.url : String(request));
        if (address.origin !== communityOrigin || !address.pathname.startsWith(`${COMMUNITY_INDEX_HTTP_PATH_V1}/`)) {
            return realFetch(request, init);
        }
        return realFetch(new URL(`${address.pathname}${address.search}`, server.baseUrl), init);
    });
    onTestFinished(() => fetchBoundary.mockRestore());

    const recipientClient = await connect(recipient.accountSigningSeed);
    const recipientScope = getActiveServerAccountScope();
    expect(recipientScope?.accountId).toBeTruthy();
    expect(recipientScope?.accountId).not.toBe(publisherScope.accountId);
    const listing = { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: published.value.slug };
    const latest = await executeTheme(recipientClient, THEME_ACTION_IDS.storeGet, { listing });
    expect(latest.faces.map(face => face.profile.name)).toEqual(['New ink']);
    const pinnedListing = { ...listing, version: published.value.version };
    const pinned = await executeTheme(recipientClient, THEME_ACTION_IDS.storeGet, { listing: pinnedListing });
    expect(pinned.faces.map(face => face.profile.name)).toEqual(['Original ink']);
    const readInventory = () => listArtifactsViaApi({ baseUrl: server.baseUrl, token: recipient.token });
    const before = (await readInventory()).map(row => row.id);
    // The Store hands Try the face returned by the opened listing and its unversioned listing identity.
    const preview = await executeTheme(recipientClient, THEME_ACTION_IDS.tryOn, {
        document: pinned.faces[0]!, mode: 'dark', origin: { kind: 'store', listing },
    });
    expect((await readInventory()).map(row => row.id)).toEqual(before);
    const kept = await executeTheme(recipientClient, THEME_ACTION_IDS.keep, { previewRef: preview.previewRef });
    const copy = kept.entry?.reference;
    if (!copy || copy.kind !== 'artifact') throw new Error('Keep returned no recipient Artifact');
    expect(copy.id).not.toBe(ref.id);
    expect((await readInventory()).filter(row => !before.includes(row.id)).map(row => row.id)).toEqual([copy.id]);
    await disconnect();

    const reopenedClient = await connect(recipient.accountSigningSeed);
    const reopened = await executeTheme(reopenedClient, THEME_ACTION_IDS.get, { ref: copy, include: ['document'] });
    expect(reopened).toMatchObject({ entry: { source: { kind: 'store', provenance: {
        ...listing, ref: { kind: 'version', version: published.value.version },
    } } }, document: { profile: { name: 'Original ink' } } });
    const refused = await fetch(new URL(`/v1/artifacts/${encodeURIComponent(copy.id)}`, server.baseUrl), {
        headers: { Authorization: `Bearer ${publisher.token}` },
    });
    expect(refused.status).toBe(404);
});
