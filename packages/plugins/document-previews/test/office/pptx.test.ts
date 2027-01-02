import { readArtifactBodyEditionFactsV1, type ArtifactBodyEditionFactsV1 } from '@happier-dev/plugin-sdk/protocol';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactUpdateInputV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { editPptx, inspectPptx } from '../../src/office/pptx.js';
import { inspectPptxPicture } from '../../src/office/pptxPicture.js';
import { activate, manifest } from '../../src/manifest.js';
import { betterOfficeDependencyId, betterOfficeVersion } from '../../src/office/betterOffice.js';
import { OFFICE_ACTION_IDS } from '../../src/office/officeActionIds.js';
import { runBetterOfficeCli } from './betterOfficeCli.js';

const picture = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
const missing = 'slide:0:256:shape:99';
type Kit = Awaited<ReturnType<typeof createPluginTestkit>>;
/** An edit names its slide and its picture as the question shows them. A test that gives no picture takes what Inspect answers. */
const editDeck = async (kit: Kit, input: unknown, caller: Parameters<Kit['invokeAction']>[2]) => {
    const { operations, ...rest } = input as { address: object; operations?: { kind: string; place: { slide: number; picture?: string } }[] };
    return kit.invokeAction(OFFICE_ACTION_IDS.edit, { ...rest, ...(operations ? { operations: await Promise.all(operations.map(async ({ place: { slide, ...place }, ...operation }) => {
        const picture = operation.kind !== 'replacePicture' ? undefined : place.picture ?? await kit.invokeAction(OFFICE_ACTION_IDS.inspect,
            { address: { ...rest.address, place: { ...place, slide } } }, caller).then(result => (result as { operationPlace?: { picture?: string } }).operationPlace?.picture, () => undefined) ?? '?';
        return { ...operation, place: { ...place, slideNumber: slide + 1, ...(picture === undefined ? {} : { picture }) } };
    })) } : {}) }, caller);
};
const fixture = (name: string) => readFile(new URL('./fixtures/' + name, import.meta.url));
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('batches pictures without exposing image bytes in the deltas', async ({ onTestFinished }) => {
    const bytes = await fixture('b.pptx');
    const directory = await mkdtemp(join(tmpdir(), 'deck-batch-test-'));
    onTestFinished(() => rm(directory, { force: true, recursive: true }));
    const source = join(directory, 'before.pptx');
    const target = join(directory, 'after.pptx');
    await writeFile(source, bytes);
    const old = await inspectPptx(bytes, picture);
    if (old.kind !== 'picture') throw new Error('Expected to open the first picture');
    const image = await fixture('new.png');
    const edit = (shapeId: string) => editPptx({
        bytes, source, target, label: 'Selected picture', signal: new AbortController().signal,
        run: async () => { throw new Error('Unexpected BetterOffice launch'); },
        readImage: async () => image,
        operations: [
            { kind: 'replacePicture', place: picture, image: { path: 'input.png' } },
            { kind: 'replacePicture', place: { ...picture, shapeId }, description: 'Final description' },
        ],
    });
    await expect(edit(missing)).rejects.toMatchObject({ code: 'placeNotFound' });
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(source)).toEqual(bytes);

    const change = await edit(picture.shapeId);
    expect(change).toEqual({
        changes: [{ place: picture, label: 'Selected picture', part: 'picture', before: old.description, after: 'Final description',
            pictureBefore: { part: 'ppt/media/image1.jpg' } }],
        consequences: [],
        notices: ['previousPictureMayRemain'],
        edition: { previousPictureMayRemain: true, previousPictureParts: ['ppt/media/image1.jpg'] },
    });
    expect(await inspectPptx(await readFile(target), picture)).toMatchObject({ description: 'Final description', replaceable: true });
    expect(await readFile(source)).toEqual(bytes);
});

const betterOfficePorts = {
    managedServices: { dependencies: { async ensure(id: string) {
        expect(id).toBe(betterOfficeDependencyId);
        return { state: 'ready', id, version: betterOfficeVersion, sourceId: 'dependency.betteroffice',
            executable: { kind: 'managedDependency', id } };
    } } },
    exec: { async run(request: Parameters<PluginServices['exec']['run']>[0]) {
        return runBetterOfficeCli(request.args ?? [], request.stdin);
    } },
};

async function workspaceDeck(onCleanup: (callback: () => Promise<void>) => void, deck: string | Buffer = 'b.pptx') {
    const original = typeof deck === 'string' ? await fixture(deck) : deck;
    let opened = original;
    let loseReply = false;
    let writes = 0;
    const image = await fixture('new.png');
    const directory = await mkdtemp(join(tmpdir(), 'deck-action-test-'));
    onCleanup(() => rm(directory, { force: true, recursive: true }));
    const source = { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'deck.pptx' } as const;
    const requesterAccount = { accountId: 'requester' };
    const person = { requesterAccount, surface: 'ui' } as const;
    const agent = { requesterAccount, surface: 'agent', agentCaller: true, sessionId: 'session' } as const;
    const services = {
        fs: { async getPluginDataDirectory() { return directory; } },
        ...betterOfficePorts,
        worktreeEnvironment: { async admitCheckout(input: { workspaceId: string; machineId: string; access: 'read' | 'write' }) {
            expect(input).toMatchObject({ workspaceId: source.workspaceId, machineId: source.machineId });
            return {
                async readFiles(paths: readonly string[]) {
                    return paths.map(path => path === source.path ? opened : path === 'image.png' ? image : undefined);
                },
                ...(input.access === 'write' ? { async replaceFile(req: { bytes: Uint8Array; expectedHash: string; path: string }) {
                    expect(req.path).toBe(source.path);
                    if (digest(opened) !== req.expectedHash) return { success: false, errorCode: 'hash_mismatch' };
                    opened = Buffer.from(req.bytes);
                    writes++;
                    if (loseReply) throw new Error('Checkout replacement reply lost');
                    return { success: true, hash: digest(opened) };
                } } : {}),
            };
        } },
    // The testkit replaces the checkout and daemon OS ports; the CLI still runs.
    } as unknown as Partial<PluginServices>;
    const kit = await createPluginTestkit({ manifest, module: { activate }, services });
    onCleanup(() => kit.dispose());
    const address = () => ({ v: 1, source, sha256: digest(opened), place: picture, label: picture.shapeId });
    return { kit, source, person, agent, original, address, directory, opened: () => opened,
        writes: () => writes, loseReply: (value: boolean) => { loseReply = value; },
        putBack: () => { opened = original; } };
}

test.skipIf(!process.env.HAPPIER_TEST_WORD_CLI)('publishes real text and picture editing in one guarded Action write', async ({ onTestFinished }) => {
    const { kit, agent, person, original, address, directory, opened, writes } = await workspaceDeck(onTestFinished);
    const title = { ...picture, shapeId: 'slide:0:256:shape:0' };
    const inspected = await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: { ...address(), place: title } }, agent) as { operationPlace: { slideNumber: number; text: string } };
    const { slideNumber, ...place } = inspected.operationPlace;
    // The answer's place is what an operation takes: the slide counted from 1, as the question shows it.
    expect(slideNumber).toBe(1);
    const read = { ...place, slide: slideNumber - 1 };
    const operations = [
        { kind: 'replaceText', place: read, text: 'Updated outline' },
        { kind: 'replacePicture', place: picture, image: { path: 'image.png' }, description: 'Updated caption' },
    ] as const;
    await expect(editDeck(kit, { address: address(), operations: [
        operations[0], { ...operations[1], place: { ...picture, shapeId: missing } },
    ] }, agent)).rejects.toMatchObject({ code: 'placeNotFound', message: 'This place is no longer in the file, so the file stays as it was.' });
    // The question shows the words the Agent gave as the present ones, so others in the file stop the change.
    await expect(editDeck(kit, { address: address(), operations: [
        { ...operations[0], place: { ...read, text: 'Another title' } },
    ] }, agent)).rejects.toMatchObject({ code: 'STALE_TARGET', message: expect.stringMatching(/given as its present content/u) });
    // The same for the picture: the other one of the slide has another name.
    await expect(editDeck(kit, { address: address(), operations: [
        { ...operations[1], place: { ...picture, picture: '9 · Another picture' } },
    ] }, agent)).rejects.toMatchObject({ code: 'STALE_TARGET', message: expect.stringMatching(/given as its present content/u) });
    const layout = 'layout:ppt/slideLayouts/slideLayout7.xml:0';
    expect(await editDeck(kit, { address: address(), operations: [{ ...operations[1], place: { ...picture, shapeId: layout } }] }, agent).then(() => '', (error: Error) => error.message)).toMatch(/file stays as it was\.$/u);
    expect(writes()).toBe(0);
    expect(opened()).toEqual(original);

    const changeId = randomUUID();
    const result = await editDeck(kit, { address: address(), changeId, operations }, agent);
    expect(result).toMatchObject({ kind: 'edited', change: { changeId,
        before: { sha256: digest(original) }, after: { sha256: digest(opened()) },
        changes: [{ place: title, after: 'Updated outline' }, { place: picture, part: 'picture', after: 'Updated caption' }],
    } });
    expect(writes()).toBe(1);
    const review = join(directory, digest(Buffer.from(agent.requesterAccount.accountId)), changeId);
    expect((await readdir(review)).sort()).toEqual(['after.pptx', 'answered', 'before.pptx', 'change.json']);
    await expect(kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: { ...address(), place: title } }, person))
        .resolves.toMatchObject({ kind: 'inspected', pptxText: { text: 'Updated outline' } });
    await expect(kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: address() }, person))
        .resolves.toMatchObject({ kind: 'inspected', picture: { description: 'Updated caption' } });
    await kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation: { kind: 'undo' } }, person);
    expect(opened()).toEqual(original);
}, 30_000);

test('joins a workspace picture change, keeps the first before, and guards picture bytes from agents', async ({ onTestFinished }) => {
    const { kit, source, person, agent, original, address, directory, opened, loseReply } = await workspaceDeck(onTestFinished);
    const changeId = randomUUID();
    const published = await editDeck(kit, {
        address: address(), changeId, operations: [{ kind: 'replacePicture', place: picture, image: { path: 'image.png' } }],
    }, agent);
    expect(published).toMatchObject({ kind: 'edited', change: { changeId,
        before: { sha256: digest(original) }, after: { sha256: digest(opened()) },
        changes: [{ place: picture, part: 'picture' }], notices: ['previousPictureMayRemain'],
    } });
    await expect(kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId, pictureBefore: picture }, agent))
        .rejects.toMatchObject({ code: 'access_denied' });
    const before = await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId, pictureBefore: picture }, person);
    expect(before).toMatchObject({ kind: 'picture_before', contentType: expect.stringMatching(/^image\//), base64: expect.any(String) });
    expect(await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId, pictureBefore: picture }, {
        requesterAccount: { accountId: 'other' }, surface: 'ui',
    })).toEqual({ kind: 'no_review' });
    const joined = await editDeck(kit, {
        address: address(), joins: changeId, operations: [{ kind: 'replacePicture', place: picture, description: 'Final description' }],
    }, person);
    expect(joined).toMatchObject({ kind: 'edited', change: { changeId,
        before: { sha256: digest(original) }, after: { sha256: digest(opened()) },
        changes: [{ place: picture, part: 'picture', after: 'Final description' }], notices: ['previousPictureMayRemain'],
    } });
    expect(await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId, pictureBefore: picture }, person)).toEqual(before);
    const review = join(directory, digest(Buffer.from(person.requesterAccount.accountId)), changeId);
    const joinedReview = (await readdir(review)).find(entry => entry.startsWith('joined-'));
    expect(joinedReview).toBeDefined();
    expect((await readdir(join(review, joinedReview!))).sort()).toEqual(['after.pptx', 'answered', 'change.json']);
    loseReply(true);
    await expect(editDeck(kit, {
        address: address(), joins: changeId, operations: [{ kind: 'replacePicture', place: picture, description: 'Recovered description' }],
    }, person)).rejects.toThrow();
    loseReply(false);
    expect(await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256: digest(opened()) }, person))
        .toMatchObject({ kind: 'review', state: 'prepared', change: { changeId, before: { sha256: digest(original) },
            changes: [{ place: picture, part: 'picture', after: 'Recovered description' }] } });
    expect(await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: address() }, person))
        .toMatchObject({ kind: 'inspected', picture: { description: 'Recovered description', replaceable: true } });
    expect(await kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation: { kind: 'undo' } }, person))
        .toMatchObject({ kind: 'undone' });
    expect(opened()).toEqual(original);
    const standalone = await editDeck(kit, {
        address: address(), operations: [{ kind: 'replacePicture', place: picture, description: 'Standalone description' }],
    }, person);
    expect(standalone).toMatchObject({ kind: 'edited', change: { before: { sha256: digest(original) },
        changes: [{ place: picture, part: 'pictureDescription', after: 'Standalone description' }], notices: [],
    } });
});

/** The picture of the slide also stands in the slide's layout. */
async function pictureInLayout() {
    const parts = unzipSync(await fixture('a.pptx'));
    const inherited = unzipSync(await fixture('d-layout.pptx'));
    for (const part of ['ppt/slideLayouts/slideLayout7.xml', 'ppt/slideLayouts/_rels/slideLayout7.xml.rels']) parts[part] = inherited[part]!;
    return Buffer.from(zipSync(parts));
}

/** The slide no longer shows the picture, but still holds a relationship to it. */
async function pictureLeftOver() {
    const parts = unzipSync(await fixture('b.pptx'));
    const slide = 'ppt/slides/slide2.xml';
    parts[slide] = strToU8(strFromU8(parts[slide]!).replace(/<p:pic>.*?<\/p:pic>/gsu, ''));
    return Buffer.from(zipSync(parts));
}

test.for([
    { name: 'on two slides', deck: () => fixture('b.pptx'), slides: [1, 2], mayRemain: true },
    { name: 'nowhere else', deck: () => fixture('a.pptx'), slides: undefined, mayRemain: undefined },
    { name: 'only in a layout', deck: pictureInLayout, slides: undefined, mayRemain: true },
    { name: 'on its own slide, with a relationship left over on another', deck: pictureLeftOver, slides: [1], mayRemain: true },
])('names the slides that still show the replaced picture: $name', async ({ deck, slides, mayRemain }, { onTestFinished }) => {
    const { kit, source, person, address, opened } = await workspaceDeck(onTestFinished, await deck());
    await editDeck(kit, { address: address(), operations: [{ kind: 'replacePicture', place: picture, image: { path: 'image.png' } }] }, person);
    const review = await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256: digest(opened()) }, person) as {
        previousPictureMayRemain?: true; change: { changes: { pictureBefore?: { slides?: number[] } }[] } };
    expect(review.previousPictureMayRemain).toBe(mayRemain);
    expect(review.change.changes).toHaveLength(1);
    expect(review.change.changes[0]!.pictureBefore?.slides).toEqual(slides);
});

test('names the slides again when more pictures are replaced in the same change', async ({ onTestFinished }) => {
    const { kit, person, address } = await workspaceDeck(onTestFinished);
    const changeId = randomUUID();
    const slides = async (input: object) => {
        const { change } = await editDeck(kit, { address: address(), ...input }, person) as { change: { changes: { pictureBefore?: { slides?: number[] } }[] } };
        return change.changes.map(delta => delta.pictureBefore?.slides);
    };
    const replace = (place: object) => [{ kind: 'replacePicture', place, image: { path: 'image.png' } }];
    expect(await slides({ changeId, operations: replace(picture) })).toEqual([[1, 2]]);
    expect(await slides({ joins: changeId, operations: replace({ ...picture, shapeId: 'slide:0:256:shape:2' }) })).toEqual([[2], [2]]);
    expect(await slides({ joins: changeId, operations: [{ kind: 'replacePicture', place: picture, description: 'The new one' }] })).toEqual([[2], [2]]);
    expect(await slides({ joins: changeId, operations: replace({ ...picture, slide: 1, shapeId: 'slide:1:257:shape:1' }) })).toEqual([undefined, undefined, undefined]);
});

test('a deck change is over once somebody puts the original back, also after another picture was joined to it', async ({ onTestFinished }) => {
    const { kit, source, person, original, address, opened, loseReply, putBack } = await workspaceDeck(onTestFinished);
    const edit = (input: object) => 'operation' in input ? kit.invokeAction(OFFICE_ACTION_IDS.settle, input, person) : editDeck(kit, input, person);
    const reopen = () => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256: digest(opened()) }, person);
    const describe = (description: string) => [{ kind: 'replacePicture', place: picture, description }];
    const changeId = randomUUID();
    await edit({ address: address(), changeId, operations: describe('First description') });
    await edit({ address: address(), joins: changeId, operations: describe('Second description') });
    const joined = Buffer.from(opened());
    putBack();
    expect(await reopen()).toEqual({ kind: 'no_review' });
    // Applying it again writes the joined change, and a lost reply leaves that change to be settled.
    loseReply(true);
    await expect(edit({ changeId, operation: { kind: 'applyAgain' } })).rejects.toThrow();
    loseReply(false);
    expect(opened()).toEqual(joined);
    putBack();
    expect(await reopen()).toMatchObject({ kind: 'review', state: 'original', change: { changeId } });
    await edit({ changeId, operation: { kind: 'applyAgain' } });
    expect(opened()).toEqual(joined);
    await edit({ changeId, operation: { kind: 'undo' } });
    expect(opened()).toEqual(original);
});

test.for(['a.pptx', 'b.pptx'])('reports the kept workspace edition notice for %s by its exact digest', async (name, { onTestFinished }) => {
    const { kit, source, person, original, address, opened, directory } = await workspaceDeck(onTestFinished, name);
    const changeId = randomUUID();
    const edition = name === 'b.pptx' ? { previousPictureMayRemain: true } : {};
    const edit = (input: object) => 'operation' in input ? kit.invokeAction(OFFICE_ACTION_IDS.settle, input, person) : editDeck(kit, input, person);
    const inspect = (observedSha256: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256 }, person);
    await edit({ address: address(), changeId, operations: [{ kind: 'replacePicture', place: picture, image: { path: 'image.png' } }] });
    expect(await inspect(digest(opened()))).toMatchObject({ kind: 'review', state: 'prepared', ...edition });
    const joined = await edit({ address: address(), joins: changeId, operations: [
        { kind: 'replacePicture', place: picture, description: 'Caption after replacing the picture' },
    ] });
    expect(joined).toMatchObject({ kind: 'edited', change: { after: { sha256: digest(opened()) } } });
    expect(await edit({ changeId, operation: { kind: 'keep' } })).toEqual({ kind: 'kept', ...edition });
    expect(await inspect(digest(opened()))).toEqual({ kind: 'no_review', ...edition });
    expect(await inspect(digest(original))).toEqual({ kind: 'no_review' });
    const review = join(directory, digest(Buffer.from(person.requesterAccount.accountId)), changeId);
    if (name === 'b.pptx') {
        expect((await readdir(review)).sort()).toEqual(['answered', 'kept.json']);
        await rm(join(review, 'kept.json'));
    }
    expect(await inspect(digest(opened()))).toEqual({ kind: 'no_review' });
});

const sharedPicturePlaces = [picture, { ...picture, shapeId: 'slide:0:256:shape:2' },
    { ...picture, slide: 1, shapeId: 'slide:1:257:shape:1' }];
const caption = { kind: 'replacePicture', place: picture, description: 'Caption in another editing session' };

test('keeps the warning on a separate workspace caption edit after Keep', async ({ onTestFinished }) => {
    const { kit, source, person, address, opened } = await workspaceDeck(onTestFinished);
    const changeId = randomUUID();
    const edit = (input: object) => 'operation' in input ? kit.invokeAction(OFFICE_ACTION_IDS.settle, input, person) : editDeck(kit, input, person);
    await edit({ address: address(), changeId, operations: [{ kind: 'replacePicture', place: picture, image: { path: 'image.png' } }] });
    await edit({ changeId, operation: { kind: 'keep' } });
    await edit({ address: address(), operations: [caption] });
    expect(await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256: digest(opened()) }, person))
        .toMatchObject({ kind: 'review', state: 'prepared', previousPictureMayRemain: true });
});

test('ends a joined workspace warning when the last shared picture is removed', async ({ onTestFinished }) => {
    const { kit, person, address, opened } = await workspaceDeck(onTestFinished);
    const changeId = randomUUID();
    const edit = (input: object) => 'operation' in input ? kit.invokeAction(OFFICE_ACTION_IDS.settle, input, person) : editDeck(kit, input, person);
    const replacements = sharedPicturePlaces.map(place => ({ kind: 'replacePicture', place, image: { path: 'image.png' } }));
    await edit({ address: address(), changeId, operations: replacements.slice(0, 1) });
    const final = await edit({ address: address(), joins: changeId, operations: replacements.slice(1) });
    expect(final).toMatchObject({ kind: 'edited', change: { after: { sha256: digest(opened()) }, notices: [] } });
    expect(await edit({ changeId, operation: { kind: 'keep' } })).toEqual({ kind: 'kept' });
});

test.for(['a.pptx', 'b.pptx'])('edits and restores kept Artifact editions of %s without a checkout', async (name, { onTestFinished }) => {
    const original = await fixture(name);
    const image = await fixture('new.png');
    const directory = await mkdtemp(join(tmpdir(), 'deck-artifact-test-'));
    onTestFinished(() => rm(directory, { force: true, recursive: true }));
    const artifactId = 'returned-deck';
    const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const editions = new Map<number, { bytes: Uint8Array } & ArtifactBodyEditionFactsV1>([[6, { bytes: original }]]);
    let head = 6;
    let header: unknown = { title: name };
    const revision = (bodyVersion: number) => ({ bodyVersion, headerVersion: 4 });
    type Request = { artifactId: string; revision?: { bodyVersion: number };
        expectedRevision?: ReturnType<typeof revision>; uploadHandle?: string; bodyVersion?: number };
    type Transfer = NonNullable<Parameters<PluginServices['actions']['execute']>[2]>['artifactBinaryTransfer'];
    let pluginData = directory;
    let loseNextUpdate = false;
    const reads: number[] = [];
    const services = {
        ...betterOfficePorts,
        fs: { async getPluginDataDirectory() { return pluginData; } },
        actions: { async execute(id: string, input: Request, options: { artifactBinaryTransfer?: Transfer }) {
            expect(input.artifactId).toBe(artifactId);
            if (id === 'artifact.get') {
                const version = input.revision?.bodyVersion ?? head;
                if (options.artifactBinaryTransfer?.opened) reads.push(version);
                const edition = editions.get(version)!;
                options.artifactBinaryTransfer?.opened?.(artifactId, edition.bytes, {
                    ...readArtifactBodyEditionFactsV1(edition),
                });
                return { artifact: { artifactId, revision: revision(version), header,
                    body: { mime, sha256: digest(edition.bytes) }, provenance: readArtifactBodyEditionFactsV1(edition) } };
            }
            expect(input.expectedRevision).toEqual(revision(head));
            if (id === 'artifact.update') {
                const nextHeader = ArtifactUpdateInputV1Schema.parse(input).header;
                // The header is readable wherever the file is shared, so it never holds the words of a change.
                expect(nextHeader).toEqual({ title: name, officeWordReview: {
                    changeId: expect.any(String), source: expect.objectContaining({ artifactId }),
                    before: { sha256: expect.any(String), revision: expect.any(String) }, after: { sha256: expect.any(String) },
                    changes: [], consequences: [], notices: [],
                } });
                const staged = options.artifactBinaryTransfer?.consume?.({
                    artifactId, expectedRevision: input.expectedRevision, uploadHandle: input.uploadHandle!,
                });
                expect(staged?.mime).toBe(mime);
                if (!staged) throw new Error('Artifact update requires staged bytes');
                expect(staged).not.toHaveProperty('previousPictureParts');
                if (loseNextUpdate) {
                    loseNextUpdate = false;
                    throw new PluginError({ code: 'ECONNRESET', effectAttempted: true });
                }
                header = nextHeader;
                editions.set(++head, staged);
            } else if (id === 'artifact.revisions.restore') {
                editions.set(++head, editions.get(input.bodyVersion!)!);
            } else throw new Error('Unexpected Artifact action: ' + id);
            return { artifactId, revision: revision(head) };
        } },
    // The testkit replaces the Artifact transport and plugin data-directory lookup.
    } as unknown as Partial<PluginServices>;
    const kit = await createPluginTestkit({ manifest, module: { activate }, services });
    onTestFinished(() => kit.dispose());
    const person = { requesterAccount: { accountId: 'deck-reader' }, surface: 'ui' } as const;
    const source = () => ({ kind: 'artifact', artifactId, revision: String(head) } as const);
    const address = () => ({ v: 1, source: source(), sha256: digest(editions.get(head)!.bytes), place: picture, label: 'Picture' });
    const edit = (input: object) => 'operation' in input ? kit.invokeAction(OFFICE_ACTION_IDS.settle, input, person) : editDeck(kit, input, person);
    const inspect = (input: unknown) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, input, person);
    const changeId = randomUUID();
    const previousPictureMayRemain = name === 'b.pptx' ? true : undefined;

    const first = await edit({ address: address(), changeId, operations: [
        { kind: 'replacePicture', place: picture, image: { kind: 'sent', base64: image.toString('base64') } },
    ] });
    expect(first).toMatchObject({ kind: 'edited', change: { before: { revision: '6' }, after: { revision: '7' },
        notices: previousPictureMayRemain ? ['previousPictureMayRemain'] : [],
    } });
    expect(editions.get(head)?.previousPictureMayRemain).toBe(previousPictureMayRemain);
    const old = await inspectPptxPicture({ bytes: original, place: picture });
    if (!old.image) throw new Error('Expected the original picture');
    const before = { kind: 'picture_before', contentType: old.image.contentType, base64: Buffer.from(old.image.bytes).toString('base64') };
    expect(await inspect({ changeId, pictureBefore: picture })).toEqual(before);
    const title = { ...picture, shapeId: 'slide:0:256:shape:0' };
    const textEdits = process.env.HAPPIER_TEST_WORD_CLI
        ? [{ kind: 'replaceText', place: { ...title, text: (await inspectPptx(original, title) as { text: string }).text }, text: 'Updated outline' }] : [];
    const joinCaption = () => edit({ address: address(), joins: changeId, operations: [
        ...textEdits,
        { kind: 'replacePicture', place: picture, description: 'Final caption' },
    ] });
    loseNextUpdate = true;
    await expect(joinCaption()).rejects.toMatchObject({ code: 'action_outcome_unknown' });
    expect(head).toBe(7);
    await expect.soft(inspect({ source: source(), observedSha256: address().sha256, changeId }))
        .resolves.toMatchObject({ kind: 'review', state: 'prepared', change: { changeId, after: { revision: '7' } } });
    await expect(edit({ changeId, operation: { kind: 'applyAgain' } })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await joinCaption()).toMatchObject({ kind: 'edited', change: { changeId, before: { revision: '6' }, after: { revision: '8' },
        changes: expect.arrayContaining([expect.objectContaining({ place: picture, part: 'picture', after: 'Final caption' })]),
    } });
    expect(editions.get(head)?.previousPictureMayRemain).toBe(previousPictureMayRemain);
    expect(editions.size).toBe(3);
    if (textEdits.length) {
        expect(await inspectPptx(editions.get(head)!.bytes, title)).toMatchObject({ kind: 'text', text: 'Updated outline' });
    }
    expect(await inspect({ changeId, pictureBefore: picture })).toEqual(before);
    loseNextUpdate = true;
    await expect(edit({ address: address(), joins: changeId, operations: [
        { kind: 'replacePicture', place: picture, description: 'Unanswered before Undo' },
    ] })).rejects.toMatchObject({ code: 'action_outcome_unknown' });
    expect(await edit({ changeId, operation: { kind: 'undo' } })).toMatchObject({ kind: 'undone' });
    const reviews = join(directory, digest(Buffer.from(person.requesterAccount.accountId)));
    await expect(readdir(join(reviews, changeId))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(editions.get(head)).toEqual({ bytes: original });
    expect(await inspect({ source: source(), observedSha256: address().sha256 })).toEqual({ kind: 'no_review' });

    const keptId = randomUUID();
    await edit({ address: address(), changeId: keptId, operations: [
        { kind: 'replacePicture', place: picture, image: { kind: 'sent', base64: image.toString('base64') } },
    ] });
    loseNextUpdate = true;
    await expect(edit({ address: address(), joins: keptId, operations: [
        { kind: 'replacePicture', place: picture, description: 'Unanswered before Keep' },
    ] })).rejects.toMatchObject({ code: 'action_outcome_unknown' });
    expect(await edit({ changeId: keptId, operation: { kind: 'keep' } })).toEqual({
        kind: 'kept', ...(previousPictureMayRemain ? { previousPictureMayRemain } : {}),
    });
    expect(await readdir(join(reviews, keptId))).toEqual(['kept.json']);
    pluginData = join(directory, 'other-device');
    reads.length = 0;
    expect(await inspect({ source: source(), observedSha256: address().sha256 })).toEqual({
        kind: 'no_review', ...(previousPictureMayRemain ? { previousPictureMayRemain } : {}),
    });
    expect.soft(reads).toEqual([]);
    if (previousPictureMayRemain) {
        const captionId = randomUUID();
        await edit({ address: address(), changeId: captionId, operations: [caption] });
        expect.soft(editions.get(head)?.previousPictureMayRemain).toBe(true);
        const replacements = sharedPicturePlaces.slice(1).map(place => ({
            kind: 'replacePicture', place, image: { kind: 'sent', base64: image.toString('base64') },
        }));
        await edit({ address: address(), joins: captionId, operations: replacements });
        expect(editions.get(head)?.previousPictureMayRemain).toBe(true);
        await edit({ changeId: captionId, operation: { kind: 'undo' } });
        expect(editions.get(head)?.previousPictureMayRemain).toBe(true);

        pluginData = directory;
        const kept = address();
        const localCaptionId = randomUUID();
        expect(await edit({ address: kept, changeId: localCaptionId, operations: [caption] }))
            .toMatchObject({ kind: 'edited', change: { notices: ['previousPictureMayRemain'] } });
        expect(await edit({ changeId: localCaptionId, operation: { kind: 'undo' } })).toMatchObject({ kind: 'undone' });
        expect(address().sha256).toBe(kept.sha256);
        expect(source().revision).not.toBe(kept.source.revision);

        const finalId = randomUUID();
        expect(await edit({ address: address(), changeId: finalId, operations: replacements.slice(0, 1) }))
            .toMatchObject({ kind: 'edited', change: { notices: ['previousPictureMayRemain'] } });
        const final = await edit({ address: address(), joins: finalId, operations: replacements.slice(1) });
        expect(final).toMatchObject({ kind: 'edited', change: { notices: [] } });
        expect(editions.get(head)).not.toHaveProperty('previousPictureMayRemain');
        expect(await edit({ changeId: finalId, operation: { kind: 'keep' } })).toEqual({ kind: 'kept' });
        expect(await inspect({ source: source(), observedSha256: address().sha256 })).toEqual({ kind: 'no_review' });
    }
});
