import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createStore } from 'zustand/vanilla';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createArtifactsDomain, type ArtifactsDomain } from '@/sync/store/domains/artifacts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { serverAccountScopeKeySuffix, storedKeyNamesAccount } from '@/sync/domains/scope/serverAccountScope';
import { prepareWarmCacheEncryptionKey } from '@/sync/domains/state/warmCacheEncryptionKey';
import { createNativeAccountCoverFiles, forgetNativeAccountCoversWhere, retireNativeAccountCovers } from './nativeCacheFileSink';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('@/platform/randomUUID', () => ({ randomUUID: () => 'temporary' }));

vi.mock('expo-file-system', async () => (await import('@/dev/testkit/mocks/expoCoverFileSystem')).createExpoCoverFileSystemBoundary());

const home = { serverId: 'home', accountId: 'account' };
const otherHome = { ...home, serverId: 'another-home' };
const otherAccount = { ...home, accountId: 'another-account' };
const light = { artifactId: 'same-design', revision: '1', theme: 'light' } as const;
const dark = { ...light, theme: 'dark' } as const;
const next = { ...light, revision: '2' } as const;
const png = 'iVBORw0KGgo=';
const { signal } = new AbortController();

beforeAll(prepareWarmCacheEncryptionKey);
afterEach(() => forgetNativeAccountCoversWhere(() => true));

async function accountFiles(scope: typeof home) {
    const { Paths } = await import('expo-file-system');
    const folder = join(String(Paths.cache), 'happier-artifact-covers', encodeURIComponent(serverAccountScopeKeySuffix(scope)));
    if (!existsSync(folder)) return [];
    return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => join(entry.parentPath, entry.name));
}

describe('private native cover file custody', () => {
    it('keeps encrypted cover bytes on disk and gives the reopened image the original PNG', async () => {
        const { Paths } = await import('expo-file-system');
        const cache = String(Paths.cache);
        const owner = createNativeAccountCoverFiles(home);
        await owner.write(light, png, signal);
        const files = readdirSync(cache, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
        expect(files).toHaveLength(1);
        const bytes = readFileSync(join(files[0]!.parentPath, files[0]!.name));
        expect(bytes.includes(Buffer.from(png, 'base64'))).toBe(false);
        expect(await createNativeAccountCoverFiles(home).read(light, signal)).toBe(`data:image/png;base64,${png}`);
    });

    it('replaces older revisions, keeps themes separate, and removes only the retired Design or Account', async () => {
        const owner = createNativeAccountCoverFiles(home);
        const remote = createNativeAccountCoverFiles(otherHome);
        const second = createNativeAccountCoverFiles(otherAccount);
        await owner.write(light, png, signal);
        await owner.write(dark, png, signal);
        await remote.write(light, png, signal);
        await second.write(light, png, signal);
        const previous = await accountFiles(home);
        expect(previous).toHaveLength(2);
        expect(await createNativeAccountCoverFiles(home).read(light, signal)).toBe(`data:image/png;base64,${png}`);
        await owner.write(next, png, signal);
        expect(previous.some(existsSync)).toBe(false);
        expect(await accountFiles(home)).toHaveLength(1);
        retireNativeAccountCovers(home, light.artifactId);
        await vi.waitFor(async () => expect(await accountFiles(home)).toEqual([]));
        expect(await accountFiles(otherHome)).toHaveLength(1);
        expect(await accountFiles(otherAccount)).toHaveLength(1);
        await owner.write(next, png, signal);
        await forgetNativeAccountCoversWhere(key => storedKeyNamesAccount(key, home.serverId, home.accountId));
        expect(await accountFiles(home)).toEqual([]);
        expect(await accountFiles(otherHome)).toHaveLength(1);
        expect(await accountFiles(otherAccount)).toHaveLength(1);
    });
});

describe('reconciliation of private native covers', () => {
    it.each(['a Design deleted while the App was closed', 'a Design that stopped being shared with this Account'])(
        'deletes the retained file for %s on the authenticated change read',
        async (event) => {
            const artifactId = '22759499-01b4-4fd8-86f1-05e8171f54fc';
            const address = { ...light, artifactId };
            await createNativeAccountCoverFiles(home).write(address, png, signal);
            await createNativeAccountCoverFiles(otherAccount).write(address, png, signal);
            const [file] = await accountFiles(home);
            const [other] = await accountFiles(otherAccount);
            expect(existsSync(file!)).toBe(true);
            expect(existsSync(other!)).toBe(true);
            const store = createStore<ArtifactsDomain & { profileScope: typeof home }>((set, get) => ({
                ...createArtifactsDomain({ set, get }),
                profileScope: home,
            }));
            // The deleted Work is missing from memory on startup. A revoked Work is already mounted.
            if (event === 'a Design that stopped being shared with this Account') {
                store.getState().applyArtifacts([{
                    id: artifactId, title: 'Private cover', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Private cover' },
                    access: 'view', isDecrypted: true, seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1,
                }]);
                expect(store.getState().artifacts[artifactId]).toBeDefined();
            }

            const { fetchAndApplyArtifactChanges } = await import('@/sync/engine/artifacts/syncArtifacts');
            await fetchAndApplyArtifactChanges({
                credentials: { token: 'account-change-read' }, encryption: null, artifactDataKeys: new Map(), artifactIds: [artifactId],
                request: async (path, init) => {
                    expect(path).toBe('/v1/artifacts/read');
                    return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id => ({
                        artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false,
                    }));
                },
                getCurrentArtifacts: () => store.getState().artifacts,
                applyArtifacts: store.getState().applyArtifacts,
                deleteArtifact: store.getState().deleteArtifact,
            });

            expect(store.getState().artifacts[artifactId]).toBeUndefined();
            await vi.waitFor(() => expect(existsSync(file!)).toBe(false));
            expect(existsSync(other!)).toBe(true);
        },
    );
});
