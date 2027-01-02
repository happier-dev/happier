import { createHash } from 'node:crypto';
import { beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { manifest } from '@happier-dev/plugins-document-previews/manifest';
import {
    computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema,
    type PluginUiHostApiRequestEnvelopeV1,
} from '@happier-dev/protocol/plugins/ui';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginUiRendererV2Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';

import { createOfficeTyping } from '../../../../../../packages/plugins/document-previews/src/office/typing/createOfficeTyping';
import { typedWordsOnDevice } from '../../../../../../packages/plugins/document-previews/src/office/typing/typedWords';
import { createHydratedPlainMachineFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { clearPluginAccountAvailabilityProjection, ensureBundledPluginUiDeclarationsLoaded,
    replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { storage } from '@/sync/domains/state/storageStore';
import { createCanonicalPluginReactNativeHostApiAdapter } from '../reactNative/hostApi';
import { createBoundPluginSurfaceController } from './boundPluginSurfaceController';
import { createPluginSurfaceHostedFileHead } from './pluginSurfaceHostedFileHead';
import type { PluginSurfaceOpenableContentBinding } from './pluginSurfaceOpenableContent';

// The browser's own store takes no backslash in a key.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const NORA = { serverId: 'home-kiln', accountId: 'nora' };
const LAPTOP = 'nora-laptop';
const COLLEAGUE = 'colleague-computer';
const place = { format: 'docx', paragraph: 0, text: 'Dear shops,' } as const;
const { views = [], renderers = [] } = manifest.contributes.ui ?? {};
const view = views.find(({ id }) => id === 'docx-project-file')!;
const renderer = PluginUiRendererV2Schema.parse(renderers.find(({ id }) => id === view.renderer));

/** One letter on a computer: what its page opens and saves. */
function createLetter(path = 'letter.docx', machineId = LAPTOP) {
    let text = place.text as string;
    const revision = () => createHash('sha256').update(text).digest('hex');
    const ref = { kind: 'workspaceFile', handle: 'opened_letter' } as const;
    const content: PluginSurfaceOpenableContentBinding = {
        ref,
        stat: async () => ({ status: 'ready', sizeBytes: text.length, contentClass: 'binary',
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', revision: revision() }),
        read: async () => ({ status: 'ready', revision: revision(), content: { kind: 'base64', base64: Buffer.from(text).toString('base64') } }),
        save: async request => {
            if (request.expectedRevision !== revision()) return { status: 'changed' };
            text = Buffer.from(request.base64, 'base64').toString();
            return { status: 'saved', revision: revision() };
        },
    };
    return { path, machineId, ref, content, revision, text: () => text };
}

/** Opens the letter's page as the App does: the shipped manifest asks, the App's own controller answers. */
async function openPage(letter: ReturnType<typeof createLetter>, scope = NORA, machineId: string | null = LAPTOP) {
    if (renderer.kind !== 'hostedWeb') throw new Error('A Word file opens in the App\'s own web page');
    const controller = createBoundPluginSurfaceController({
        facts: {
            pluginId: manifest.id, contributionId: view.id, surfaceId: `surfacePlacement:${manifest.id}:${view.id}`, placement: 'browserSurface',
            rendererKind: 'hostedWeb', platform: 'web', channel: 'internal', machineId, serverId: scope.serverId, occurrenceId: 'letter-page',
            executionOrigin: machineId ? { serverIdentityId: scope.serverId,
                materializationRef: { machineId, materializationId: 'document-previews-current', pluginId: manifest.id } } : null,
            resourceCapability: { readable: true, dynamic: true }, interactionEnabled: true, daemonInteractionEnabled: true,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            openableContentRequiredHostMethods: renderer.requiredHostMethods,
        },
        binding: { openableContent: letter.content, fileHead: createPluginSurfaceHostedFileHead() },
    });
    const { api: host, dispose } = createCanonicalPluginReactNativeHostApiAdapter({
        surface: createPluginSurfaceContextFixture({ target: { kind: 'app' },
            mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: view.id }, container: 'detailsTab' } }),
        requestSurface: controller.surfaceContext, installedMethods: controller.installedMethods,
        getInstalledMethods: () => controller.installedMethods, getAdmissionMethods: () => controller.admissionMethods,
        handleRequest: controller.hostApi.handleRequest,
    });
    let shown = letter.text();
    const words = typedWordsOnDevice(host, { kind: 'workspaceFile', workspaceId: 'shop', machineId: letter.machineId, path: letter.path });
    const typing = createOfficeTyping({
        // Only the drawn letter is replaced: a paragraph that can be read, changed and turned into the file's bytes.
        adapter: {
            open: async bytes => { shown = Buffer.from(bytes).toString(); },
            save: async () => Buffer.from(shown),
            read: async () => ({ ok: true, input: 'lines', typed: shown, shown }),
            edit: async edit => { if (edit.kind === 'replaceText') shown = edit.text; },
            following: async () => [],
            paragraphs: async () => [shown],
        },
        host, ref: letter.ref, bytes: Buffer.from(letter.text()), revision: letter.revision(), locale: 'en',
        typedWords: await words.read(), onTyped: words.keep,
    });
    const close = () => { dispose(); controller.dispose(); };
    onTestFinished(close);
    return {
        controller, host, typing, words,
        typed: () => typing.get().drafts.map(draft => draft.typed),
        async type(text: string) {
            await typing.begin(place, 'Greeting');
            typing.type(text);
            words.flush();
            await vi.waitFor(() => expect(typing.get().onlyHere).toBeTypeOf('boolean'));
        },
        close,
    };
}

/** The App carries its own Office page, as every installed App does. */
beforeAll(async () => {
    const release = PluginPortableReleaseManifestV1Schema.parse(manifest);
    const graphs = ['office-docx', 'office-xlsx'].map(artifactId => {
        const file = { relativePath: `hosted-web/${artifactId}/index.html`, bytes: new TextEncoder().encode('<main id="office"></main>') };
        return PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'hostedWeb', entry: file.relativePath,
            files: [{ relativePath: file.relativePath, digest: computePluginUiArtifactSha256DigestV1(file.bytes), byteSize: file.bytes.byteLength }],
            digest: computePluginUiArtifactFileSetSha256DigestV1([file]), builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '^1.0.0' });
    });
    const restore = installBundledPluginUiDeclarationsForTests([{ pluginId: release.id, pluginVersion: release.version,
        packageName: '@happier-dev/plugins-document-previews', displayName: 'Document previews', normalizedManifest: release,
        artifactGraphs: graphs, entriesById: projectPluginPortableUiDeclarationsV1(release, graphs) }]);
    await ensureBundledPluginUiDeclarationsLoaded();
    return restore;
});

/** The App's list of computers for the person who is signed in: their own, and the other one as shared with them. */
function signIn({ serverId, accountId } = NORA) {
    const [own, shared] = accountId === 'colleague' ? [COLLEAGUE, LAPTOP] : [LAPTOP, COLLEAGUE];
    storage.setState({ machineListStatusByServerId: { [serverId]: 'idle' }, machineListByServerId: { [serverId]: [
        createHydratedPlainMachineFixture({ id: own, accountId, machine: { isShared: false } }),
        createMachineFixture({ id: shared, isShared: true, access: { role: 'use', accessState: 'ready', resourceMode: 'plain',
            custodian: { accountId: 'somebody-else', displayName: 'Somebody else' } } }),
    ] } });
}
beforeEach(() => {
    const previous = storage.getState();
    signIn();
    onTestFinished(() => {
        storage.setState(previous);
        for (const key of keptOnDevice()) getPersistenceStorage().delete(key);
    });
});
const keptOnDevice = () => getPersistenceStorage().getAllKeys().filter(key => key.startsWith('plugin-device-state:'));

it('gives words typed in a file back after a reload and forgets them after Save', async () => {
    const letter = createLetter();
    const before = await openPage(letter);
    await before.type('Dear friends,');
    before.close();

    const reloaded = await openPage(letter);
    await vi.waitFor(() => expect(reloaded.typed()).toEqual(['Dear friends,']));
    expect(letter.text()).toBe('Dear shops,');
    await reloaded.typing.save();
    expect(reloaded.typing.get().phase).toEqual({ kind: 'saved' });
    expect(letter.text()).toBe('Dear friends,');
    reloaded.close();
    await vi.waitFor(() => expect(keptOnDevice()).toEqual([]));

    expect(await (await openPage(letter)).words.read()).toBeNull();
});

it('says in the App what a file page tells the person, also once another file has taken its place', async () => {
    onTestFinished(() => retirePresentationNotice());
    const page = await openPage(createLetter());
    await page.host.notify('Letter to our shops is as it was');
    page.close();
    await expect(page.host.notify('Said too late')).rejects.toBeDefined();
    expect(readPresentationNotices().map(({ message }) => message)).toEqual(['Letter to our shops is as it was']);
});

it('keeps the words of two Homes, two Accounts and two files apart', async () => {
    const letter = createLetter();
    const owners = [
        { name: 'this letter', letter, scope: NORA },
        { name: 'the same path at another Home', letter, scope: { ...NORA, serverId: 'home-school' } },
        { name: 'another Account at this Home', letter, scope: { ...NORA, accountId: 'theo' } },
        { name: 'the same name in another folder', letter: createLetter('archive/letter.docx'), scope: NORA },
    ];
    for (const { name, letter, scope } of owners) {
        signIn(scope);
        const page = await openPage(letter, scope);
        expect(await page.words.read()).toBeNull();
        await page.type(name);
        page.close();
    }
    for (const { name, letter, scope } of owners) {
        signIn(scope);
        const page = await openPage(letter, scope);
        await vi.waitFor(() => expect(page.typed()).toEqual([name]));
        page.close();
    }
});

it('says that words the device has no room for stand only in this page', async () => {
    const letter = createLetter();
    const page = await openPage(letter);
    await page.type('Dear friends,');
    expect(page.typing.get().onlyHere).toBe(false);
    // A browser refuses a write past the room it gives this site.
    const set = vi.spyOn(getPersistenceStorage(), 'set').mockImplementation(() => { throw new DOMException('No room left', 'QuotaExceededError'); });
    onTestFinished(() => set.mockRestore());
    await page.type('Dear friends of the kiln,');
    await vi.waitFor(() => expect(page.typing.get().onlyHere).toBe(true));
    expect(page.typed()).toEqual(['Dear friends of the kiln,']);
});

it('gives words typed in a file on a colleague\'s computer back on the person\'s own device only', async () => {
    const letter = createLetter('letter.docx', COLLEAGUE);
    const colleague = { ...NORA, accountId: 'colleague' };
    const openOwnCopy = (scope: typeof NORA) => {
        signIn(scope);
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
        onTestFinished(() => clearPluginAccountAvailabilityProjection());
        return openPage(letter, scope, COLLEAGUE);
    };
    const before = await openOwnCopy(NORA);
    await before.type('Dear friends,');
    before.close();

    const theirs = await openOwnCopy(colleague);
    expect(theirs.typing.get().canSave).toBe(true);
    expect(await theirs.words.read()).toBeNull();
    theirs.close();

    const reloaded = await openOwnCopy(NORA);
    await vi.waitFor(() => expect(reloaded.typed()).toEqual(['Dear friends,']));
});

it.each([['another person\'s computer', COLLEAGUE], ['a computer that isn\'t known yet', 'unknown-computer'], ['no computer', null]] as const)(
    'gives a page whose code comes from %s no place for words on this device', async (_from, machineId) => {
        const letter = createLetter();
        const own = await openPage(letter);
        await own.type('Dear friends,');
        own.close();
        const kept = keptOnDevice();
        expect(kept).toHaveLength(1);

        const page = await openPage(letter, NORA, machineId);
        // Such a page can't save, so it offers no typing either.
        expect(page.typing.get()).toMatchObject({ canSave: false, drafts: [] });
        const ask = (payload: object) => page.controller.hostApi.handleRequest({ version: 1, requestId: 'direct', surface: page.controller.surfaceContext,
            method: 'deviceState', payload } as PluginUiHostApiRequestEnvelopeV1);
        const key = 'typed:["shop","nora-laptop","letter.docx"]';
        for (const payload of [{ operation: 'read', key }, { operation: 'write', key, value: 'Dear strangers,' }, { operation: 'remove', key }]) {
            expect(await ask(payload)).toEqual({ status: 'unavailable', reason: 'scope_unavailable' });
        }
        page.close();
        expect(keptOnDevice()).toEqual(kept);
        const again = await openPage(letter);
        await vi.waitFor(() => expect(again.typed()).toEqual(['Dear friends,']));
    });
