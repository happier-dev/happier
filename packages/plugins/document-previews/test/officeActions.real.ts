import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { pluginActionRequiresPresentUserIntent, pluginActionRequiresSessionContext } from '@happier-dev/protocol/plugins/actions/invocation';
import { expect, test } from 'vitest';
import { DocumentArchive } from '../src/archive.js';
import { activate, manifest } from '../src/manifest.js';
import { OFFICE_ACTION_IDS } from '../src/office/officeActionIds.js';

const samples = new URL('./fixtures/office/', import.meta.url);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const cli = promisify(execFile);

/** The pinned engine itself; only starting it is replaced. */
function enginePorts(onLaunch?: () => void) {
    return {
        managedServices: { dependencies: { async ensure() {
            if (!process.env.HAPPIER_TEST_WORD_CLI) throw new Error('Set HAPPIER_TEST_WORD_CLI to the exact BetterOffice CLI 0.2.0 bin with agents 0.6.0.');
            return { state: 'ready', id: 'betteroffice', version: '0.2.0', sourceId: 'dependency.betteroffice',
                executable: { kind: 'managedDependency', id: 'betteroffice' } };
        } } },
        exec: { async run(request: Parameters<PluginServices['exec']['run']>[0]) {
            onLaunch?.();
            const entry = process.env.HAPPIER_TEST_WORD_CLI!;
            let result;
            let exitCode = 0;
            try {
                const child = cli(process.execPath, [entry, ...request.args ?? []], { encoding: 'buffer' });
                child.child.stdin?.end(request.stdin);
                result = await child;
            } catch (error) {
                const child = error as { code: unknown; stdout: Buffer; stderr: Buffer };
                if (typeof child.code !== 'number') throw error;
                exitCode = child.code;
                result = child;
            }
            return { stdout: result.stdout, stderr: result.stderr, stdoutTruncated: false, stderrTruncated: false,
                termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } } };
        } },
    };
}

async function fixture(name: string, onCleanup: (callback: () => Promise<void>) => void, sheet = 'Inputs') {
    const root = await mkdtemp(join(tmpdir(), 'happier-price-test-'));
    onCleanup(() => rm(root, { force: true, recursive: true }));
    const path = join(root, name);
    await copyFile(fileURLToPath(new URL(name, samples)), path);
    const original = await readFile(path);
    const source = { kind: 'workspaceFile', workspaceId: 'workspace', machineId: 'machine', path: name } as const;
    const address = { v: 1, source, sha256: sha256(original), place: { format: 'xlsx', sheet, range: 'B4:B9' }, label: `Sheet ${sheet}, B4:B9` };
    // What B6 holds in this sample: an Agent's call names it, so the question can show old and new.
    const was = name === 'sheet-pivot.xlsx' ? null : name === 'workbook-review-before.xlsx' ? 24 : 7;
    let reply: 'before' | 'after' | undefined;
    let writes = 0;
    let launches = 0;
    let reads = 0;
    const requesterAccount = { accountId: 'agent-requester' };
    const services = {
        fs: { async getPluginDataDirectory(input?: { relativePath?: string }) {
            const directory = join(root, 'plugin-data', input?.relativePath ?? '');
            await mkdir(directory, { recursive: true });
            return directory;
        } },
        ...enginePorts(() => { launches++; }),
        worktreeEnvironment: { async admitCheckout(input: { workspaceId: string; machineId: string; access: 'read' | 'write' }) {
            expect(input).toMatchObject({ workspaceId: source.workspaceId, machineId: source.machineId });
            return {
                async readFiles(paths: readonly string[]) {
                    expect(paths).toEqual([name]);
                    reads++;
                    return [await readFile(path)];
                },
                ...(input.access === 'write' ? { async replaceFile(req: { bytes: Uint8Array; expectedHash: string; path: string }) {
                    expect(req.path).toBe(name);
                    if (reply === 'before') throw new PluginError({ code: 'reply_lost' });
                    if (sha256(await readFile(path)) !== req.expectedHash) {
                        return { success: false, errorCode: 'hash_mismatch', error: 'Changed by another writer' };
                    }
                    const staged = join(root, 'replacement');
                    await writeFile(staged, req.bytes);
                    await rename(staged, path);
                    writes++;
                    if (reply === 'after') throw new PluginError({ code: 'reply_lost' });
                    return { success: true, hash: sha256(req.bytes) };
                } } : {}),
            };
        } },
    // The testkit replaces only the OS/external service ports used by this Action.
    } as unknown as Partial<PluginServices>;
    const kit = await createPluginTestkit({ manifest, module: { activate }, services });
    onCleanup(() => kit.dispose());
    const edit = (changeId = randomUUID(), opened = address, operations = [
        { kind: 'setCells', sheet, cells: [{ ref: 'B6', value: 19, was }] },
    ]) => kit.invokeAction(OFFICE_ACTION_IDS.edit, {
        address: opened, changeId, operations,
    }, { requesterAccount, agentCaller: true, surface: 'agent', sessionId: 'agent-session' });
    const inspect = (opened = address) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: opened }, { requesterAccount, surface: 'ui' });
    const { sha256: _, ...unread } = address;
    const readNow = () => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: unread }, { requesterAccount, surface: 'agent' });
    const review = (changeId: string, account = requesterAccount) =>
        kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId }, { requesterAccount: account, surface: 'ui' });
    const reopen = (observedSha256?: string, account = requesterAccount) =>
        kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, ...(observedSha256 ? { observedSha256 } : {}) }, { requesterAccount: account, surface: 'ui' });
    const follow = (changeId: string, kind: 'undo' | 'keep' | 'applyAgain', account = requesterAccount) =>
        kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation: { kind } }, { requesterAccount: account, surface: 'ui' });
    /** What an Agent changes in one answer, and the person settles at once. */
    const answer = {
        edit: (cells: readonly object[], opened = address) => kit.invokeAction(OFFICE_ACTION_IDS.edit, { address: opened, operations: [{ kind: 'setCells', sheet, cells }] },
            { requesterAccount, agentCaller: true, surface: 'agent', sessionId: 'agent-session', requesterSessionId: 'agent-session', requesterTurnId: 'answer' }),
        list: (groupId: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { groupId }, { requesterAccount, surface: 'ui' }),
        settle: (groupId: string, kind: 'undo' | 'keep') => kit.invokeAction(OFFICE_ACTION_IDS.settle, { groupId, operation: { kind } }, { requesterAccount, surface: 'ui' }),
    };
    return { address, answer, edit, inspect, readNow, review, reopen, follow, original, path, writes: () => writes, reads: () => reads, launches: () => launches,
        loseReply: (point?: 'before' | 'after') => { reply = point; } };
}

test('PRICE edits workbook bytes once with cross-sheet consequences, then Undo and Keep', async ({ onTestFinished }) => {
    const book = await fixture('sheet-priced.xlsx', onTestFinished);
    const inspected = await book.inspect();
    expect(inspected).toMatchObject({ kind: 'inspected', sheets: ['Inputs', 'Summary'],
        cells: expect.arrayContaining([expect.objectContaining({ ref: 'B6', value: 7, name: 'Porcelain', text: '€7' })]) });
    const id = randomUUID();
    const result = await book.edit(id, book.address, [
        { kind: 'setCells', sheet: 'Inputs', cells: [{ ref: 'B6', value: 19, was: 7 }] },
    ]);
    const after = await readFile(book.path);
    expect(result).toMatchObject({ kind: 'edited', change: {
        changeId: id, before: { sha256: sha256(book.original) }, after: { sha256: sha256(after) },
        changes: [
            { place: { sheet: 'Inputs', range: 'B6' }, before: 7, after: 19, name: 'Porcelain', beforeText: '€7', afterText: '€19' },
        ],
        consequences: [
            { place: { sheet: 'Summary', range: 'A1' }, before: 14, after: 38 },
            { place: { sheet: 'Summary', range: 'A2' }, before: 13, after: 25 },
            { place: { sheet: 'Inputs', range: 'C6' }, before: 12, after: 24, name: 'Porcelain' },
        ],
    } });
    expect(book.writes()).toBe(1);
    const readsBeforeReopen = book.reads();
    expect(await book.reopen(sha256(after))).toMatchObject({ kind: 'review', state: 'prepared', change: { changeId: id } });
    expect(await book.reopen(sha256(after), { accountId: 'installed-account' })).toEqual({ kind: 'no_review' });
    expect(book.reads()).toBe(readsBeforeReopen);
    expect(await book.review(id, { accountId: 'installed-account' })).toEqual({ kind: 'no_review' });
    await expect(book.follow(id, 'undo', { accountId: 'installed-account' })).rejects.toMatchObject({ code: 'office_change_not_found' });
    expect(await book.follow(id, 'undo')).toMatchObject({ kind: 'undone' });
    expect(await readFile(book.path)).toEqual(book.original);
    expect(await book.review(id)).toEqual({ kind: 'no_review' });
    expect(await book.reopen(sha256(book.original))).toEqual({ kind: 'no_review' });
    const second = randomUUID();
    await book.edit(second);
    expect(await book.follow(second, 'keep')).toEqual({ kind: 'kept' });
    expect(book.writes()).toBe(3);
    const kept = await readFile(book.path);
    // Neither refusal names the new hash: only a read of the place gives it, together with what stands there.
    const changedSince = 'The file has changed since it was read, so it stays as it is.';
    await expect(book.inspect()).rejects.toMatchObject({ code: 'hash_mismatch',
        message: 'The file has changed since it was read. Leave sha256 out of the address to read it as it is now.' });
    await expect(book.edit()).rejects.toMatchObject({ code: 'hash_mismatch', message: changedSince });
    expect(await book.readNow()).toMatchObject({ address: { sha256: sha256(kept) }, cells: expect.arrayContaining([
        expect.objectContaining({ ref: 'B6', value: 19 }),
    ]) });
    expect(await book.inspect({ ...book.address, sha256: sha256(kept) })).toMatchObject({ cells: expect.arrayContaining([
        expect.objectContaining({ ref: 'B6', value: 19 }),
    ]) });
});

test.for(['undo', 'keep'] as const)('two edits of one workbook in one answer are settled together by one %s', async (kind, { onTestFinished }) => {
    const book = await fixture('sheet-priced.xlsx', onTestFinished);
    const cells = async () => (await book.readNow() as { cells: { ref: string; value: unknown }[] }).cells
        .flatMap(({ ref, value }) => ref === 'B5' || ref === 'B6' ? [[ref, value]] : []);
    const before = await cells();
    const was = before.find(([ref]) => ref === 'B5')![1];
    const first = await book.answer.edit([{ ref: 'B6', value: 19, was: 7 }]) as { change: { groupId: string } };
    const between = await readFile(book.path);
    await book.answer.edit([{ ref: 'B5', value: 8, was }], { ...book.address, sha256: sha256(between) });
    const after = await readFile(book.path);
    const { groupId } = first.change;
    expect(await book.answer.list(groupId)).toMatchObject({ kind: 'review_group', changes: [{ place: { range: 'B6' } }, { place: { range: 'B5' } }] });
    expect(await cells()).toEqual([['B5', 8], ['B6', 19]]);
    expect(await book.answer.settle(groupId, kind)).toMatchObject({ kind: 'settled_group', files: [{ status: 'done' }] });
    expect(await readFile(book.path)).toEqual(kind === 'undo' ? book.original : after);
    expect(await cells()).toEqual(kind === 'undo' ? before : [['B5', 8], ['B6', 19]]);
    // Nothing is left to mark, here or when the file is opened again.
    expect(await book.answer.list(groupId)).toMatchObject({ changes: [] });
    expect(await book.reopen(sha256(await readFile(book.path)))).toMatchObject({ kind: 'no_review' });
});

test('PRICE reports evaluated workbook consequences when the edit fills missing formula caches', async ({ onTestFinished }) => {
    const book = await fixture('workbook-review-before.xlsx', onTestFinished, 'Prices');
    expect(await book.edit()).toMatchObject({ kind: 'edited', change: {
        changes: [{ place: { sheet: 'Prices', range: 'B6' }, before: 24, after: 19 }],
        consequences: [
            { place: { sheet: 'Prices', range: 'D10' }, name: 'Total', before: 224, after: 214, beforeText: '€224', afterText: '€214' },
            { place: { sheet: 'Delivery', range: 'B2' }, name: 'Order', before: 224, after: 214 },
            { place: { sheet: 'Prices', range: 'D6' }, name: 'Porcelain', before: 48, after: 38 },
        ],
    } });
});

test('a whole column of prices starts the engine as often as one price', async ({ onTestFinished }) => {
    const prices: Record<string, number> = { B4: 14, B5: 17, B6: 24, B7: 16, B8: 11, B9: 20 };
    const change = async (refs: string[]) => {
        const book = await fixture('workbook-review-before.xlsx', onTestFinished, 'Prices');
        const result = await book.edit(randomUUID(), book.address, [{ kind: 'setCells', sheet: 'Prices',
            cells: refs.map(ref => ({ ref, value: prices[ref]! + 1, was: prices[ref]! })) }]);
        return { result, launches: book.launches() };
    };
    const one = await change(['B6']);
    const all = await change(Object.keys(prices));
    expect(all.result).toMatchObject({ change: { changes: Object.entries(prices).map(([ref, was]) => ({
        place: { range: ref }, before: was, after: was + 1, beforeText: `€${was}`, afterText: `€${was + 1}`,
    })) } });
    // Apart from the prices themselves, the totals beside them stand in one column as well.
    expect(all.launches).toBeLessThanOrEqual(one.launches);
});

test('an answered change is over once somebody puts the original back', async ({ onTestFinished }) => {
    const book = await fixture('sheet-plain.xlsx', onTestFinished);
    const id = randomUUID();
    await book.edit(id);
    const prepared = await readFile(book.path);
    await writeFile(book.path, book.original);
    expect(await book.reopen(sha256(book.original))).toEqual({ kind: 'no_review' });
    // Undo is refused because the original is already there: the change stays over.
    await expect(book.follow(id, 'undo')).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(await book.reopen(sha256(book.original))).toEqual({ kind: 'no_review' });
    // Applying it again opens it again, so a write that never arrived is offered once more.
    book.loseReply('before');
    await expect(book.follow(id, 'applyAgain')).rejects.toMatchObject({ code: 'reply_lost' });
    expect(await book.reopen(sha256(book.original))).toMatchObject({ state: 'original', change: { changeId: id } });
    book.loseReply();
    await writeFile(book.path, prepared);
    expect(await book.reopen(sha256(prepared))).toMatchObject({ state: 'prepared', change: { changeId: id } });
});

test('a cell that holds something else than the change names is refused with what it holds', async ({ onTestFinished }) => {
    const book = await fixture('sheet-priced.xlsx', onTestFinished);
    const set = (cells: { ref: string; value: number; was: string | number }[]) => book.edit(randomUUID(), book.address, [{ kind: 'setCells', sheet: 'Inputs', cells }]);
    // The written form isn't the stored value.
    await expect(set([{ ref: 'B6', value: 19, was: '€7' }])).rejects.toMatchObject({ code: 'hash_mismatch', message: expect.stringMatching(/^Inputs B6: .*read/iu),
        details: { cells: [{ sheet: 'Inputs', ref: 'B6', value: 7 }] } });
    // A formula cell is compared by its formula, not by the number it shows.
    const refused = await set([{ ref: 'C6', value: 1, was: 12 }]).catch((error: PluginError) => error);
    expect(refused).toMatchObject({ code: 'hash_mismatch', details: { cells: [{ sheet: 'Inputs', ref: 'C6', value: expect.stringMatching(/^=.+/) }] } });
    expect(await readFile(book.path)).toEqual(book.original);
    expect(await book.reopen(sha256(book.original))).toEqual({ kind: 'no_review' });
    const { value } = (refused as unknown as { details: { cells: { value: string }[] } }).details.cells[0]!;
    await expect(set([{ ref: 'b6', value: 19, was: 7 }, { ref: 'C6', value: 1, was: value }])).resolves.toMatchObject({ kind: 'edited' });
});

test('a cell that shares its formula is still named as a formula, and an unknown sheet never reads as empty', async ({ onTestFinished }) => {
    const book = await fixture('sheet-shared.xlsx', onTestFinished);
    const set = (sheet: string, ref: string, was: string | number | null) => book.edit(randomUUID(), book.address, [{ kind: 'setCells', sheet, cells: [{ ref, value: 1, was }] }]);
    // The file keeps D6's formula in C6 only. The number D6 shows must not pass for it.
    const refused = await set('Inputs', 'D6', 12).catch((error: PluginError) => error);
    expect(refused).toMatchObject({ code: 'hash_mismatch', details: { cells: [{ sheet: 'Inputs', ref: 'D6', value: '=C6+C7' }] } });
    // An answered question keeps the message only: it names the cell, not what the cell holds.
    expect((refused as unknown as PluginError).message).toContain('Inputs D6');
    expect((refused as unknown as PluginError).message).not.toContain('C6+C7');
    await expect(set('Nowhere', 'B6', null)).rejects.toMatchObject({ code: 'UNKNOWN_SHEET' });
    expect(await readFile(book.path)).toEqual(book.original);
    await expect(set('Inputs', 'F6', null)).resolves.toMatchObject({ kind: 'edited' });
    await writeFile(book.path, book.original);
    await expect(set('Inputs', 'D6', '=C6+C7')).resolves.toMatchObject({ kind: 'edited' });
});

test('lost replies are resolved by hashes and stale Undo preserves another writer', async ({ onTestFinished }) => {
    const book = await fixture('sheet-plain.xlsx', onTestFinished);
    const id = randomUUID();
    book.loseReply('before');
    await expect(book.edit(id)).rejects.toMatchObject({ code: 'reply_lost' });
    expect(await book.reopen(sha256(await readFile(book.path)))).toMatchObject({ kind: 'review', state: 'original' });
    book.loseReply();
    await book.follow(id, 'applyAgain');
    const prepared = await readFile(book.path);

    book.loseReply('before');
    await expect(book.follow(id, 'undo')).rejects.toMatchObject({ code: 'reply_lost' });
    expect(await readFile(book.path)).toEqual(prepared);
    expect(await book.reopen(sha256(prepared))).toMatchObject({ state: 'prepared', change: { changeId: id } });

    book.loseReply('after');
    await expect(book.follow(id, 'undo')).rejects.toMatchObject({ code: 'reply_lost' });
    expect(await readFile(book.path)).toEqual(book.original);
    expect(await book.reopen(sha256(book.original))).toMatchObject({ state: 'original', change: { changeId: id } });

    book.loseReply();
    await book.follow(id, 'applyAgain');
    // Drop delivery to the caller after the Action has restored the file and closed the review.
    await expect(book.follow(id, 'undo').then(result => {
        expect(result).toMatchObject({ kind: 'undone', change: { changeId: id } });
        throw new PluginError({ code: 'reply_lost' });
    })).rejects.toMatchObject({ code: 'reply_lost' });
    expect(await readFile(book.path)).toEqual(book.original);
    expect(await book.review(id)).toEqual({ kind: 'no_review' });
    expect(await book.reopen(sha256(book.original))).toEqual({ kind: 'no_review' });

    const second = randomUUID();
    book.loseReply('after');
    await expect(book.edit(second)).rejects.toMatchObject({ code: 'reply_lost' });
    expect(await book.reopen(sha256(await readFile(book.path)))).toMatchObject({ state: 'prepared', change: { changeId: second } });
    book.loseReply();
    await writeFile(book.path, book.original);
    expect(await book.reopen(sha256(await readFile(book.path)))).toMatchObject({ state: 'original', change: { changeId: second } });
    expect(await readFile(book.path)).toEqual(book.original);
    await book.follow(second, 'applyAgain');

    const otherBytes = await readFile(new URL('sheet-priced.xlsx', samples));
    await writeFile(book.path, otherBytes);
    await expect(book.follow(second, 'undo')).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(await book.reopen(sha256(await readFile(book.path)))).toMatchObject({ state: 'changed', change: { changeId: second } });
    expect(await readFile(book.path)).toEqual(otherBytes);
    const launched = book.launches();
    await expect(book.edit()).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(book.launches()).toBe(launched);
    expect(book.writes()).toBe(6);
});

test('pivot edits and locked, macro or password refusals preserve the file as required', async ({ onTestFinished }) => {
    const pivot = await fixture('sheet-pivot.xlsx', onTestFinished, 'Tabelle1');
    expect(await pivot.edit()).toMatchObject({ kind: 'edited', change: {
        changes: [{ place: { sheet: 'Tabelle1', range: 'B6' }, before: null, after: 19 }],
    } });
    expect(pivot.writes()).toBe(1);
    const before = new DocumentArchive(pivot.original);
    const after = new DocumentArchive(await readFile(pivot.path));
    const pivotParts = before.entries.filter(entry => entry.kind === 'file' && /^xl\/pivot(?:Tables|Cache)\//u.test(entry.name));
    expect(pivotParts.length).toBeGreaterThan(0);
    const signal = new AbortController().signal;
    for (const part of pivotParts) {
        const retained = after.find(part.name);
        expect(retained).toBeDefined();
        const original = await before.read(part, { remaining: part.size }, signal);
        expect(await after.read(retained!, { remaining: retained!.size }, signal)).toEqual(original);
    }
    // Both encrypted spreadsheet and Word files carry the same encrypted OOXML wrapper.
    for (const [name, code, message] of [
        ['sheet-protected.xlsx', 'locked-target', 'This part of the file is protected, so the file stays as it was.'],
        ['sheet-macro.xlsm', 'office_macros', 'This workbook has macros, so the file stays as it was.'],
        ['word-password.docx', 'office_password', 'This file has a password, so it can’t be read or changed here.'],
    ] as const) {
        const book = await fixture(name, onTestFinished);
        await expect(book.edit()).rejects.toMatchObject({ code, message });
        expect(await readFile(book.path)).toEqual(book.original);
        expect(book.writes()).toBe(0);
    }
    const putBack = await fixture('sheet-priced.xlsx', onTestFinished);
    await putBack.edit();
    expect(await putBack.reopen()).toMatchObject({ kind: 'review', state: 'prepared' });
    await writeFile(putBack.path, putBack.original);
    expect(await putBack.reopen()).toMatchObject({ kind: 'review', state: 'original' });
    const somebodys = await readFile(new URL('sheet-plain.xlsx', samples));
    await writeFile(putBack.path, somebodys);
    const unread = await putBack.reopen();
    expect(unread).toMatchObject({ kind: 'review', state: 'changed' });
    expect(JSON.stringify(unread)).not.toContain(sha256(somebodys));
    const renamed = await fixture('sheet-priced.xlsx', onTestFinished, 'Gone');
    await expect(renamed.edit()).rejects.toMatchObject({ message: 'This place is no longer in the file, so the file stays as it was.' });
    expect(await readFile(renamed.path)).toEqual(renamed.original);
    expect(renamed.writes()).toBe(0);
});

async function keptWorkbook(name: string, sheet: string, onCleanup: (callback: () => Promise<void>) => void) {
    const root = await mkdtemp(join(tmpdir(), 'happier-price-kept-'));
    onCleanup(() => rm(root, { force: true, recursive: true }));
    const original = await readFile(new URL(name, samples));
    const artifactId = 'kept-prices';
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const editions = new Map<number, Uint8Array>([[3, original]]);
    let head = 3;
    let header: unknown = { title: name };
    let saveMeanwhile: Uint8Array | undefined;
    const revision = (bodyVersion: number) => ({ bodyVersion, headerVersion: 2 });
    type Request = { revision?: { bodyVersion: number }; expectedRevision?: ReturnType<typeof revision>;
        uploadHandle?: string; bodyVersion?: number; header?: unknown };
    type Transfer = NonNullable<Parameters<PluginServices['actions']['execute']>[2]>['artifactBinaryTransfer'];
    const services = {
        fs: { async getPluginDataDirectory(input?: { relativePath?: string }) {
            const directory = join(root, 'plugin-data', input?.relativePath ?? '');
            await mkdir(directory, { recursive: true });
            return directory;
        } },
        ...enginePorts(),
        actions: { async execute(id: string, input: Request, options: { artifactBinaryTransfer?: Transfer }) {
            if (id === 'artifact.get') {
                const version = input.revision?.bodyVersion ?? head;
                options.artifactBinaryTransfer?.opened?.(artifactId, editions.get(version)!, {});
                return { artifact: { artifactId, revision: revision(version), header, body: { mime } } };
            }
            if (saveMeanwhile) editions.set(++head, saveMeanwhile);
            saveMeanwhile = undefined;
            if (input.expectedRevision?.bodyVersion !== head) throw new PluginError({ code: 'version_mismatch' });
            if (id === 'artifact.update') {
                const staged = options.artifactBinaryTransfer?.consume?.({
                    artifactId, expectedRevision: input.expectedRevision, uploadHandle: input.uploadHandle!,
                });
                if (!staged) throw new Error('Artifact update requires staged bytes');
                expect(staged.mime).toBe(mime);
                header = input.header;
                editions.set(++head, staged.bytes);
            } else if (id === 'artifact.revisions.restore') editions.set(++head, editions.get(input.bodyVersion!)!);
            else throw new Error('Unexpected Artifact action: ' + id);
            return { artifactId, revision: revision(head) };
        } },
    // The testkit replaces only the Home's Artifact transport and the OS ports of the engine.
    } as unknown as Partial<PluginServices>;
    const person = { requesterAccount: { accountId: 'agent-requester' }, surface: 'ui' } as const;
    const computer = async () => {
        const kit = await createPluginTestkit({ manifest, module: { activate }, services });
        onCleanup(() => kit.dispose());
        return kit;
    };
    let kit = await computer();
    const source = () => ({ kind: 'artifact', artifactId, revision: String(head) } as const);
    const address = () => ({ v: 1, source: source(), sha256: sha256(editions.get(head)!),
        place: { format: 'xlsx', sheet, range: 'B4:B9' }, label: `Sheet ${sheet}, B4:B9` });
    return {
        original, head: () => head, bytes: (version = head) => editions.get(version)!,
        restart: async () => { kit = await computer(); },
        saveMeanwhile: (bytes: Uint8Array) => { saveMeanwhile = bytes; },
        saveNow: (bytes: Uint8Array) => { editions.set(++head, bytes); },
        inspect: () => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: address() }, person),
        edit: (changeId: string, was: number, value = 19) => kit.invokeAction(OFFICE_ACTION_IDS.edit, { address: address(), changeId,
            operations: [{ kind: 'setCells', sheet, cells: [{ ref: 'B6', value, was }] }] }, person),
        reopen: () => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source: source(), observedSha256: sha256(editions.get(head)!) }, person),
        follow: (changeId: string, kind: 'undo' | 'keep') =>
            kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation: { kind } }, person),
    };
}

test('a kept workbook is changed, reopened and taken back like the one in a folder', async ({ onTestFinished }) => {
    const book = await keptWorkbook('workbook-review-before.xlsx', 'Prices', onTestFinished);
    expect(await book.inspect()).toMatchObject({ kind: 'inspected',
        cells: expect.arrayContaining([expect.objectContaining({ ref: 'B6', value: 24, name: 'Porcelain' })]) });
    const id = randomUUID();
    const change = { changeId: id, before: { sha256: sha256(book.original), revision: '3' }, after: { revision: '4' },
        changes: [{ place: { sheet: 'Prices', range: 'B6' }, before: 24, after: 19 }],
        consequences: [
            { place: { sheet: 'Prices', range: 'D10' }, name: 'Total', before: 224, after: 214, beforeText: '€224', afterText: '€214' },
            { place: { sheet: 'Delivery', range: 'B2' }, name: 'Order', before: 224, after: 214 },
            { place: { sheet: 'Prices', range: 'D6' }, name: 'Porcelain', before: 48, after: 38 },
        ] };
    expect(await book.edit(id, 24)).toMatchObject({ kind: 'edited', change });
    expect(book.bytes(3)).toEqual(book.original);
    expect(book.bytes(4)).not.toEqual(book.original);
    await book.restart();
    expect(await book.reopen()).toMatchObject({ kind: 'review', state: 'prepared', change });
    expect(await book.follow(id, 'undo')).toMatchObject({ kind: 'undone' });
    expect(book.bytes()).toEqual(book.original);
    expect(await book.reopen()).toEqual({ kind: 'no_review' });

    const second = randomUUID();
    await book.edit(second, 24);
    expect(await book.follow(second, 'keep')).toMatchObject({ kind: 'kept' });
    expect(await book.reopen()).toEqual({ kind: 'no_review' });
    expect(await book.inspect()).toMatchObject({ cells: expect.arrayContaining([expect.objectContaining({ ref: 'B6', value: 19 })]) });

    // Two unanswered changes: once the later one is taken back, the earlier one is over and offers no Undo.
    await book.edit(randomUUID(), 19, 21);
    const earlier = book.bytes();
    const later = randomUUID();
    await book.edit(later, 21, 22);
    expect(await book.follow(later, 'undo')).toMatchObject({ kind: 'undone' });
    expect(book.bytes()).toEqual(earlier);
    expect(await book.reopen()).toEqual({ kind: 'no_review' });
});

test('a kept workbook somebody else saved meanwhile stays theirs', async ({ onTestFinished }) => {
    const theirs = await readFile(new URL('workbook-review-after.xlsx', samples));
    const book = await keptWorkbook('workbook-review-before.xlsx', 'Prices', onTestFinished);
    book.saveMeanwhile(theirs);
    await expect(book.edit(randomUUID(), 24)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(book.head()).toBe(4);
    expect(book.bytes()).toEqual(theirs);
    expect(await book.reopen()).toEqual({ kind: 'no_review' });

    const id = randomUUID();
    await book.edit(id, 19, 21);
    book.saveNow(theirs);
    await expect(book.follow(id, 'undo')).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(book.head()).toBe(6);
    expect(book.bytes()).toEqual(theirs);
});

test.for([['sheet-macro.xlsm', 'office_macros'], ['word-password.docx', 'office_password'], ['sheet-protected.xlsx', 'locked-target']] as const)(
    'a kept %s is refused with %s and stays as it was', async ([name, code], { onTestFinished }) => {
        const book = await keptWorkbook(name, 'Inputs', onTestFinished);
        await expect(book.edit(randomUUID(), 7)).rejects.toMatchObject({ code });
        expect(book.head()).toBe(3);
        expect(book.bytes()).toEqual(book.original);
    });

test('a press by the present person answers the default confirmation, and an Agent or a saved Ask still asks', () => {
    const [action, settle] = [OFFICE_ACTION_IDS.edit, OFFICE_ACTION_IDS.settle].map(id => manifest.contributes.actions?.find(item => item.id === id));
    if (!action || !settle) throw new Error('Missing Office edit Action');
    expect(settle).toMatchObject({ surfaces: ['ui'], personOnly: true });
    expect(pluginActionRequiresSessionContext(action.scopes)).toBe(false);
    for (const kind of ['keep', 'undo', 'applyAgain']) {
        const followUp = { changeId: randomUUID(), operation: { kind } };
        expect(pluginActionRequiresPresentUserIntent(settle, 'ui', followUp, 'present_user')).toBe(false);
        expect(pluginActionRequiresPresentUserIntent(settle, 'ui', followUp, 'account_automation')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent({ ...settle, approvalRequiredByActionSettings: true },
            'ui', followUp, 'present_user')).toBe(true);
    }
    const edit = { operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ref: 'B6', value: 19, was: 24 }] }] };
    expect(pluginActionRequiresPresentUserIntent(action, 'agent', edit, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', edit, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: true },
        'ui', edit, 'present_user')).toBe(true);
});
