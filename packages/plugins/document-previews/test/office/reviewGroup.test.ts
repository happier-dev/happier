import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, onTestFinished as afterCase, test } from 'vitest';

import { activate, manifest } from '../../src/manifest.js';
import { inspectPptxPicture } from '../../src/office/pptxPicture.js';
import { OFFICE_ACTION_IDS } from '../../src/office/officeActionIds.js';

const first = 'Agenda.pptx';
const second = 'Budget.pptx';
const third = 'Schedule.pptx';
const kept = 'Minutes.pptx';
const requesterAccount = { accountId: 'guest' };
const person = { requesterAccount, surface: 'ui' } as const;
const agent = { requesterAccount, agentCaller: true, sessionId: 'session', requesterSessionId: 'session',
    requesterTurnId: 'answer', surface: 'agent' } as const;
const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const workspace = (path: string) => ({ kind: 'workspaceFile', workspaceId: path, machineId: 'computer', path } as const);

async function fixture(onCleanup: (callback: () => Promise<void>) => void) {
    const directory = await mkdtemp(join(tmpdir(), 'office-group-test-'));
    onCleanup(() => rm(directory, { force: true, recursive: true }));
    const original = await readFile(new URL('./fixtures/a.pptx', import.meta.url));
    const files = new Map([first, second, third].map(name => [name, original as Uint8Array]));
    const otherBytes = await readFile(new URL('./fixtures/b.pptx', import.meta.url));
    const writes: string[] = [];
    const hidden = new Set<string>();
    const beforeRead = new Map<string, () => void | Promise<void>>();
    const readOnly = new Set<string>();
    let lostReply: string | undefined;
    let head = 1;
    let restoredFrom: number | undefined;
    const revisions = new Map<number, Uint8Array>([[head, original]]);
    let header = { title: kept };
    const artifactId = 'result';
    const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    type Revision = { bodyVersion: number; headerVersion: number };
    type Request = { artifactId: string; revision?: Revision; expectedRevision?: Revision;
        uploadHandle?: string; bodyVersion?: number; header?: typeof header };
    type Transfer = NonNullable<Parameters<PluginServices['actions']['execute']>[2]>['artifactBinaryTransfer'];
    const services = {
        fs: { async getPluginDataDirectory() { return directory; } },
        worktreeEnvironment: { async admitCheckout({ workspaceId, access }: { workspaceId: string; access: 'read' | 'write' }) {
            if (hidden.has(workspaceId) || access === 'write' && readOnly.has(workspaceId)) return undefined;
            return {
                async readFiles(paths: readonly string[]) {
                    await beforeRead.get(workspaceId)?.();
                    return paths.map(path => files.get(path));
                },
                ...(access === 'write' ? { async replaceFile(req: { bytes: Uint8Array; expectedHash: string; path: string }) {
                    if (digest(files.get(req.path)!) !== req.expectedHash) return { success: false, errorCode: 'hash_mismatch' };
                    files.set(req.path, req.bytes);
                    writes.push(req.path);
                    if (lostReply === req.path) {
                        lostReply = undefined;
                        throw new PluginError({ code: 'reply_lost' });
                    }
                    return { success: true, hash: digest(req.bytes) };
                } } : {}),
            };
        } },
        actions: { async execute(id: string, input: Request, options: { artifactBinaryTransfer?: Transfer }) {
            expect(input.artifactId).toBe(artifactId);
            if (id === 'artifact.get') {
                const version = input.revision?.bodyVersion ?? head;
                const bytes = revisions.get(version)!;
                options.artifactBinaryTransfer?.opened?.(artifactId, bytes, {});
                return { artifact: { artifactId, revision: { bodyVersion: version, headerVersion: 1 }, header,
                    body: { mime, sha256: digest(bytes) }, access: 'edit',
                    provenance: restoredFrom === undefined ? undefined : { restoredFromBodyVersion: restoredFrom } } };
            }
            if (input.expectedRevision?.bodyVersion !== head) throw new PluginError({ code: 'version_mismatch' });
            if (id === 'artifact.update') {
                const staged = options.artifactBinaryTransfer?.consume?.({
                    artifactId, expectedRevision: input.expectedRevision, uploadHandle: input.uploadHandle!,
                });
                if (!staged) throw new Error('Artifact update needs staged bytes');
                header = input.header!;
                expect(JSON.stringify(header)).not.toContain('groupId');
                restoredFrom = undefined;
                revisions.set(++head, staged.bytes);
            } else if (id === 'artifact.revisions.restore') {
                restoredFrom = input.bodyVersion;
                revisions.set(++head, revisions.get(input.bodyVersion!)!);
            } else throw new Error('Unexpected Action: ' + id);
            writes.push(kept);
            return { artifactId, revision: { bodyVersion: head, headerVersion: 1 } };
        } },
    // The test host substitutes for the checkout and Home transports.
    } as unknown as Partial<PluginServices>;
    async function open() {
        const kit = await createPluginTestkit({ manifest, module: { activate }, services });
        onCleanup(() => kit.dispose());
        return kit;
    }
    let kit = await open();
    const bytes = (name: string) => name === kept ? revisions.get(head)! : files.get(name)!;
    const source = (name: string) => name === kept ? { kind: 'artifact', artifactId, revision: String(head) } : workspace(name);
    async function edit(name: string, caller: Parameters<typeof kit.invokeAction>[2] = agent, description = 'Updated picture', image?: object) {
        const address = { v: 1, source: source(name), place, label: 'Picture', sha256: digest(bytes(name)) };
        const inspected = await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address }, caller) as { operationPlace: unknown };
        const result = await kit.invokeAction(OFFICE_ACTION_IDS.edit, { address, operations: [
            { kind: 'replacePicture', place: inspected.operationPlace, description, ...(image ? { image } : {}) },
        ] }, caller);
        expect(result).toMatchObject({ kind: 'edited' });
        return (result as { change: { changeId: string; groupId?: string } }).change;
    }
    const group = async (name: string) => {
        const result = await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source: source(name), observedSha256: digest(bytes(name)) }, person);
        expect(result).toMatchObject({ kind: 'review', change: { groupId: expect.any(String) } });
        return (result as { change: { groupId: string } }).change.groupId;
    };
    return {
        bytes, original, otherBytes, files, readOnly, hidden, writes, edit, group,
        beforeRead,
        removeStage: (changeId: string) => rm(join(directory,
            digest(new TextEncoder().encode(requesterAccount.accountId)), changeId), { recursive: true }),
        reopen: async () => { kit = await open(); },
        loseReply: (name: string) => { lostReply = name; },
        list: (groupId: string, viewer = person) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { groupId }, viewer),
        settle: (groupId: string, kind: 'undo' | 'keep' = 'undo') =>
            kit.invokeAction(OFFICE_ACTION_IDS.settle, { groupId, operation: { kind } }, person),
        pictureBefore: (changeId: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId, pictureBefore: place }, person),
        single: (changeId: string) => kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation: { kind: 'undo' } }, person),
    };
}

test('one Answer lists its two Workspace files in order after reopening and undoes both', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    await run.edit(first);
    await run.edit(second);
    await run.edit(third, { ...agent, requesterTurnId: 'another-turn' });
    await run.reopen();
    const id = await run.group(first);
    const group = await run.list(id);
    expect(group).toMatchObject({ kind: 'review_group', unreadableFileCount: 0, changes: [
        { name: first, source: workspace(first), place },
        { name: second, source: workspace(second), place },
    ] });
    expect(await run.list(id, { ...person, requesterAccount: { accountId: 'another-person' } }))
        .toEqual({ kind: 'review_group', changes: [], unreadableFileCount: 0 });
    expect(await run.settle(id)).toMatchObject({ kind: 'settled_group', files: [
        { name: first, status: 'done' }, { name: second, status: 'done' },
    ] });
    expect(run.bytes(first)).toEqual(run.original);
    expect(run.bytes(second)).toEqual(run.original);
    expect(digest(run.bytes(third))).not.toBe(digest(run.original));
    expect(await run.settle(id)).toEqual({ kind: 'settled_group', files: [] });
});

test('lists one of two files when the other cannot be opened, without disclosing it', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    await run.edit(first);
    await run.edit(second);
    await run.edit(second, agent, 'Second description');
    const id = await run.group(first);
    run.hidden.add(second);
    expect(await run.list(id)).toEqual({ kind: 'review_group', unreadableFileCount: 1,
        changes: [expect.objectContaining({ name: first })] });
    expect(await run.settle(id)).toMatchObject({ files: [
        { name: first, status: 'done' }, { status: 'not_reachable', code: 'office_checkout_unavailable' },
    ] });
});

test('lists the other file when a stage disappears before its edition is selected', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    await run.edit(first);
    const change = await run.edit(second);
    const id = await run.group(first);
    run.files.set(second, run.otherBytes);
    run.beforeRead.set(second, () => run.removeStage(change.changeId));
    expect(await run.list(id)).toEqual({ kind: 'review_group', unreadableFileCount: 1,
        changes: [expect.objectContaining({ name: first })] });
});

test('surfaces an unexpected checkout error during review and settlement', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    await run.edit(first);
    await run.edit(second);
    const id = await run.group(first);
    const failure = new TypeError('checkout adapter failed');
    run.beforeRead.set(first, () => { throw failure; });
    await expect(run.list(id)).rejects.toMatchObject({ code: 'plugin_action_execution_failed' });
    await expect(run.settle(id)).rejects.toMatchObject({ code: 'plugin_action_execution_failed' });
});

test('one changed file stays intact and Try again settles just that file', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    await run.edit(first);
    await run.edit(second);
    const edited = run.bytes(second);
    const id = await run.group(first);
    run.files.set(second, run.otherBytes);
    expect(await run.settle(id)).toMatchObject({ files: [
        { name: first, status: 'done' }, { name: second, status: 'changed_meanwhile', code: 'hash_mismatch' },
    ] });
    expect(run.bytes(first)).toEqual(run.original);
    expect(run.bytes(second)).toEqual(run.otherBytes);
    run.files.set(second, edited);
    expect(await run.settle(id)).toMatchObject({ files: [{ name: second, status: 'done' }] });
    expect(run.bytes(second)).toEqual(run.original);
    expect(run.writes).toEqual([first, second, first, second]);
});

test('after a lost reply midway through Undo, reopening settles the remaining review without writing again', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    for (const name of [first, second, third]) await run.edit(name);
    const id = await run.group(first);
    run.loseReply(second);
    expect(await run.settle(id)).toMatchObject({ files: [
        { name: first, status: 'done' }, { name: second, status: 'not_reachable', code: 'reply_lost' }, { name: third, status: 'done' },
    ] });
    await run.reopen();
    expect(await run.settle(id)).toMatchObject({ files: [{ name: second, status: 'done' }] });
    expect(run.writes).toEqual([first, second, third, first, second, third]);
    for (const name of [first, second, third]) expect(run.bytes(name)).toEqual(run.original);
});

test.each(['keep', 'undo'] as const)('one Answer uses %s for a Workspace file and a kept result', async (kind) => {
    const run = await fixture(afterCase);
    await run.edit(first);
    await run.edit(kept);
    await run.reopen();
    const id = await run.group(kept);
    expect(await run.list(id)).toMatchObject({ changes: [{ name: first }, { name: kept }] });
    const expected = [first, kept].map(name => kind === 'undo' ? run.original : run.bytes(name));
    expect(await run.settle(id, kind)).toMatchObject({ files: [
        { name: first, status: 'done' }, { name: kept, status: 'done' },
    ] });
    expect([run.bytes(first), run.bytes(kept)]).toEqual(expected);
    expect(await run.list(id)).toEqual({ kind: 'review_group', changes: [], unreadableFileCount: 0 });
});

test.each([first, kept])('undoes successive edits in reverse edition order for %s', async (name) => {
    const run = await fixture(afterCase);
    await run.edit(name);
    await run.edit(name, agent, 'Second description');
    const id = await run.group(name);
    expect(await run.list(id)).toMatchObject({ changes: [{ name }, { name }] });
    expect(await run.settle(id)).toMatchObject({ files: [{ name, status: 'done' }] });
    expect(run.bytes(name)).toEqual(run.original);
    expect(run.writes).toEqual([name, name, name, name]);
});

test('names a readable refused file and withholds an unreadable one', async ({ onTestFinished }) => {
    const run = await fixture(onTestFinished);
    for (const name of [first, second, third]) await run.edit(name);
    const id = await run.group(first);
    run.readOnly.add(second);
    run.hidden.add(third);
    const listed = await run.list(id) as { changes: { name: string; source: object }[] };
    expect(listed).toMatchObject({ changes: [{ name: first }, { name: second }] });
    // Each file it names is the one the list named; of the other nothing is said but why.
    expect(await run.settle(id)).toEqual({ kind: 'settled_group', files: [
        { name: first, source: listed.changes[0]!.source, status: 'done' },
        { name: second, source: listed.changes[1]!.source, status: 'not_reachable', code: expect.any(String) },
        { status: 'not_reachable', code: expect.any(String) },
    ] });
    expect(run.writes).toEqual([first, second, third, first]);
    expect(JSON.stringify(await run.settle(id))).not.toContain(third);
});

test.each([person, { ...agent, requesterTurnId: undefined }])('uses single-file Undo without a requester Turn (%j)', async (caller) => {
    const run = await fixture(afterCase);
    const change = await run.edit(first, caller);
    expect(change.groupId).toBeUndefined();
    expect(await run.single(change.changeId)).toMatchObject({ kind: 'undone', change: { changeId: change.changeId } });
    expect(run.bytes(first)).toEqual(run.original);
});

test.each([first, kept])('shows the picture from before the first of two edits in one answer for %s', async name => {
    const run = await fixture(afterCase);
    const image = { kind: 'sent', base64: (await readFile(new URL('./fixtures/new.png', import.meta.url))).toString('base64') };
    const { changeId } = await run.edit(name, agent, 'New picture', image);
    await run.edit(name, agent, 'Second description');
    const old = await inspectPptxPicture({ bytes: Buffer.from(run.original), place });
    expect(await run.pictureBefore(changeId)).toEqual({ kind: 'picture_before', contentType: old.image?.contentType,
        base64: Buffer.from(old.image!.bytes).toString('base64') });
});
