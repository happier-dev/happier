import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { createYrsSession } from '@betteroffice/docx/yrs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate, manifest } from '../../src/manifest.js';
import type { OfficeChange } from '../../src/office/contracts.js';
import { docxParagraphAt, docxParagraphIndex } from '../../src/office/docxAddress.js';
import { wordParagraphName } from '../../src/office/viewer/wordNames.js';
import { OFFICE_ACTION_IDS } from '../../src/office/officeActionIds.js';

const execute = promisify(execFile);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const requesterAccount = { accountId: 'word-requester' };

async function fixture(onCleanup: (callback: () => Promise<void>) => void, losesSectionNote: boolean, artifact = false, above: readonly string[] = [],
    styleParts?: (styles: string) => string) {
    const root = await mkdtemp(join(tmpdir(), 'happier-office-word-'));
    onCleanup(() => rm(root, { force: true, recursive: true }));
    const source = { kind: 'workspaceFile', workspaceId: 'word-project', machineId: 'word-machine', path: 'example.docx' } as const;
    const zip = unzipSync(await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url)));
    if (styleParts) zip['word/styles.xml'] = strToU8(styleParts(strFromU8(zip['word/styles.xml']!)));
    const xml = strFromU8(zip['word/document.xml']!);
    const paragraph = xml.match(/<w:p>.*?<\/w:p>/u)?.[0];
    if (!paragraph?.includes('Trial sentence ')) throw new Error('Word test fixture has changed');
    const updated = xml.replace(paragraph, above.join('') + paragraph + paragraph).replaceAll(/<w:sectPrChange\b.*?<\/w:sectPrChange>/gu, '');
    zip['word/document.xml'] = strToU8(updated.replace(/<w:sectPr w:rsidR=/u,
        '<w:p><w:ins w:id="99" w:author="Earlier"><w:r><w:t>tracked</w:t></w:r></w:ins></w:p><w:sectPr w:rsidR='));
    const original = losesSectionNote
        ? await readFile(new URL('./fixtures/word-native-section-loss.docx', import.meta.url))
        : zipSync(zip);
    let opened: Uint8Array = original;
    const documents = new Map<string, Uint8Array>();
    const originalText = losesSectionNote ? 'Duplicate before.' : 'Trial sentence before.';
    const replacement = originalText.replace('before', 'after');
    const place = { format: 'docx', paragraph: above.length + 1, text: originalText } as const;
    const address = { v: 1, source, sha256: digest(original), place, label: 'Second paragraph' } as const;
    const editions = new Map<number, Uint8Array>([[6, original]]);
    const headers = new Map<number, Record<string, unknown>>([[6, { title: 'Returned Word letter' }]]);
    let head = 6;
    let loseUpdateReply: 'before' | 'after' | undefined;
    let preparedBytes: Uint8Array | undefined;
    let refuseUpdate = false;
    let abortUpdate: AbortController | undefined;
    const artifactSource = { kind: 'artifact', artifactId: 'letter-artifact', revision: '6' } as const;
    const artifactRevision = (bodyVersion: number) => ({ bodyVersion, headerVersion: 4 });
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const services = {
        ...(artifact ? { actions: { async execute(id: string, input: {
            artifactId: string; revision?: { bodyVersion: number }; expectedRevision?: { bodyVersion: number; headerVersion: number };
            uploadHandle?: string; bodyVersion?: number; header?: Record<string, unknown>;
        }, options: { signal?: AbortSignal; artifactBinaryTransfer?: { opened?: (id: string, bytes: Uint8Array) => void;
            consume?: (request: typeof input) => { bytes: Uint8Array; mime: string } | undefined } }) {
            expect(input.artifactId).toBe(artifactSource.artifactId);
            if (id === 'artifact.get') {
                const version = input.revision?.bodyVersion ?? head;
                const bytes = editions.get(version);
                if (!bytes) throw new PluginError({ code: 'artifact_revision_unavailable' });
                options.artifactBinaryTransfer?.opened?.(input.artifactId, bytes);
                return { artifact: { artifactId: input.artifactId, revision: artifactRevision(version),
                    header: headers.get(version), body: { mime } } };
            }
            if (input.expectedRevision?.bodyVersion !== head || input.expectedRevision.headerVersion !== 4) {
                throw new PluginError({ code: 'version_mismatch' });
            }
            if (id === 'artifact.update') {
                if (refuseUpdate) throw new PluginError({ code: 'access_denied' });
                const binary = options.artifactBinaryTransfer?.consume?.(input);
                expect(binary?.mime).toBe(mime);
                if (!binary) throw new Error('Artifact update requires the staged bytes');
                if (abortUpdate) {
                    preparedBytes = binary.bytes;
                    const abort = abortUpdate;
                    abortUpdate = undefined;
                    abort.abort();
                    options.signal?.throwIfAborted();
                    throw new Error('Artifact update did not receive the Action cancellation');
                }
                const lost = loseUpdateReply;
                loseUpdateReply = undefined;
                if (lost === 'before') {
                    preparedBytes = binary.bytes;
                    throw new PluginError({ code: 'ECONNRESET', effectAttempted: true });
                }
                editions.set(++head, binary.bytes);
                if (input.header) headers.set(head, input.header);
                if (lost === 'after') {
                    throw new PluginError({ code: 'version_mismatch', effectAttempted: true });
                }
            } else if (id === 'artifact.revisions.restore') {
                const bytes = editions.get(input.bodyVersion!);
                if (!bytes) throw new PluginError({ code: 'not_found' });
                const header = headers.get(head);
                editions.set(++head, bytes);
                if (header) headers.set(head, header);
            } else {
                throw new Error('Unexpected Artifact action: ' + id);
            }
            return { artifactId: input.artifactId, revision: artifactRevision(head) };
        } } } : {}),
        fs: { async getPluginDataDirectory() { return join(root, 'office'); } },
        managedServices: { dependencies: { async ensure(id: string) {
            return { state: 'ready', executable: { kind: 'managedDependency', id } };
        } } },
        exec: { clients: { async spawn(spec: { launch: { args: readonly string[] } }) {
            const mcp = process.env.HAPPIER_TEST_WORD_MCP;
            if (!mcp) throw new Error('Set HAPPIER_TEST_WORD_MCP to the pinned BetterOffice Agents 0.6.0 entry');
            const child = spawn(process.execPath, [mcp, ...spec.launch.args], { stdio: ['pipe', 'pipe', 'pipe'] });
            const exited = once(child, 'close');
            const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
            child.stderr.resume();
            let id = 0;
            return {
                client: {
                    async request(method: string, params: unknown) {
                        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
                        const reply = await lines.next();
                        if (reply.done) throw new Error('BetterOffice reader exited before its response');
                        const response = JSON.parse(reply.value);
                        if (response.error) throw new Error(JSON.stringify(response.error));
                        return response.result;
                    },
                    async notify(method: string) {
                        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
                    },
                },
                async dispose() {
                    child.stdin.end();
                    child.kill();
                    await exited;
                },
            };
        } }, async run(request: Parameters<PluginServices['exec']['run']>[0]) {
            const cli = process.env.HAPPIER_TEST_WORD_CLI;
            if (!cli) throw new Error('Set HAPPIER_TEST_WORD_CLI to the pinned BetterOffice CLI 0.2.0 entry');
            let result;
            let exitCode = 0;
            try {
                const child = execute(process.execPath, [cli, ...(request.args ?? [])], { encoding: 'buffer' });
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
        worktreeEnvironment: { async admitCheckout(input: { workspaceId: string; machineId: string; access: 'read' | 'write' }) {
            if (input.workspaceId !== source.workspaceId || input.machineId !== source.machineId) return;
            return {
                async readFiles(paths: readonly string[]) { return paths.map(path => path === source.path ? opened : documents.get(path)); },
                ...(input.access === 'write' ? { async replaceFile(req: { bytes: Uint8Array; expectedHash: string | null; path: string }) {
                    const current = req.path === source.path ? opened : documents.get(req.path);
                    if ((current ? digest(current) : null) !== req.expectedHash) {
                        return { success: false, errorCode: 'hash_mismatch' };
                    }
                    if (req.path === source.path) opened = req.bytes;
                    else documents.set(req.path, req.bytes);
                    return { success: true, hash: digest(req.bytes) };
                } } : {}),
            };
        } },
    // Replace the executed process and checkout system ports. The real Action owns admission and the review pair.
    } as unknown as Partial<PluginServices>;
    const kit = await createPluginTestkit({ manifest, module: { activate }, services });
    onCleanup(() => kit.dispose());
    const inspect = (edition: Omit<typeof address, 'source' | 'sha256'> & { sha256?: string; source: typeof source | typeof artifactSource | (Omit<typeof artifactSource, 'revision'> & { revision: string }) } = address) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: edition }, { requesterAccount, surface: 'ui' });
    const edit = (edition: Parameters<typeof inspect>[0] = address, forAgent = true, changeId?: string, place: object = {
        format: 'docx', paragraphNumber: edition.place.paragraph + 1, text: edition.place.text, shownAs: { paragraph: edition.place.paragraph + 1 },
    }, signal?: AbortSignal) => kit.invokeAction(OFFICE_ACTION_IDS.edit, {
        address: edition, ...(changeId === undefined ? {} : { changeId }), operations: [{ kind: 'replaceText', text: replacement, place }],
    }, { requesterAccount, agentCaller: forAgent, surface: forAgent ? 'agent' : 'ui', sessionId: 'word-agent', signal });
    const review = (changeId: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId }, { requesterAccount, surface: 'ui' });
    const follow = (changeId: string, operation: object) => kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation }, { requesterAccount, surface: 'ui' });
    const reopenReview = (afterSha256: string, changeId?: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect,
        { source, observedSha256: afterSha256, ...(changeId ? { changeId } : {}) },
        { requesterAccount, surface: 'ui' });
    const copyPair = (changeId: string, afterSha256: string, caller = requesterAccount, agentCaller = false) =>
        kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId, copyPair: { afterSha256 } },
            { requesterAccount: caller, surface: agentCaller ? 'agent' : 'ui', agentCaller, sessionId: 'word-agent' });
    function addEdition(bytes: Uint8Array) {
        const header = headers.get(head);
        editions.set(++head, bytes);
        if (header) headers.set(head, header);
        return { ...artifactSource, revision: String(head) };
    }
    return { address, inspect, edit, editAt: (place: object) => edit(address, true, undefined, place), review, follow, original, originalText, replacement, addEdition,
        artifactSource, editions, headers,
        loseNextUpdateReply(when: 'before' | 'after' = 'after') { loseUpdateReply = when; },
        refuseNextUpdate() { refuseUpdate = true; },
        abortNextUpdate(controller: AbortController) { abortUpdate = controller; },
        preparedBytes: () => preparedBytes,
        reopen: (source: NonNullable<Parameters<typeof inspect>[0]>['source'], observedSha256: string) =>
            kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256 }, { requesterAccount, surface: 'ui' }),
        opened: () => opened, reopenReview, copyPair,
        replaceFromOutside(bytes: Uint8Array) { opened = bytes; },
        keptDirectory: join(root, 'office', digest(Buffer.from(requesterAccount.accountId))) };
}

async function readPageParagraphs(bytes: Uint8Array) {
    const session = await createYrsSession();
    try {
        session.seedFromDocx(bytes);
        const result = session.readParagraphs({ story: 'body', view: 'accepted' });
        if (!result.ok) throw new Error('Expected the page to read the letter');
        return result.paragraphs;
    } finally {
        session.destroy();
    }
}

function wordParagraph(text: string, style?: string, outline?: number) {
    const properties = (style ? `<w:pStyle w:val="${style}"/>` : '') + (outline === undefined ? '' : `<w:outlineLvl w:val="${outline}"/>`);
    return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
}

test.for(['built-in headings without outline levels', 'ordinary Word outline levels'] as const)(
    'gives the page and the question the same paragraph name with %s', async (headings, { onTestFinished }) => {
    const ordinary = headings === 'ordinary Word outline levels';
    const file = await fixture(onTestFinished, false, false, [
        wordParagraph('We are an old house by the river.'),
        wordParagraph('Our workshop', 'Heading1'),
        wordParagraph('We fire on Tuesday.'),
        wordParagraph('Packing orders', 'Heading2'),
        wordParagraph('1 March 2027'),
    ], ordinary ? undefined : styles => styles.replaceAll(/<w:outlineLvl\b[^>]*\/>/gu, ''));
    const read = await file.inspect();
    if (read.kind !== 'inspected' || read.operationPlace?.format !== 'docx') throw new Error('Expected the read paragraph');
    const place = read.operationPlace;
    expect(place).toMatchObject({ paragraphNumber: 7, text: file.originalText, shownAs: { paragraph: 2, under: 'Packing orders' } });
    const fromPage = wordParagraphName(await readPageParagraphs(file.original), docxParagraphAt(file.address.place.paragraph).paraId);
    expect(fromPage).toEqual({ nth: 2, of: 2, heading: 'Packing orders' });
    if (!fromPage) throw new Error('Expected a paragraph name from the page');
    const shownAs = { paragraph: fromPage.nth, under: fromPage.heading };
    expect(shownAs).toEqual(place.shownAs);
    await expect(file.editAt({ ...place, shownAs: { ...shownAs, paragraph: 1 } })).rejects.toMatchObject({ code: 'STALE_TARGET' });
    await expect(file.editAt({ ...place, shownAs: { paragraph: 2 } })).rejects.toMatchObject({ code: 'STALE_TARGET' });
    // The same words stand twice, so a place without its name would leave the person guessing which one is meant.
    const { shownAs: _, ...unnamed } = place;
    await expect(file.editAt(unnamed)).rejects.toMatchObject({ code: 'STALE_TARGET', message: expect.stringMatching(/name this paragraph the way the page does/u) });
    expect(file.opened()).toEqual(file.original);
    expect(await file.editAt({ ...place, shownAs })).toMatchObject({ kind: 'edited', change: {
        changes: [{ place: file.address.place, before: file.originalText, after: file.replacement }] } });
}, 30_000);

test('uses the same resolved heading styles in the page and the native outline', async ({ onTestFinished }) => {
    const extra = (id: string, name: string, base?: string, outline?: number) =>
        `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ''}${outline === undefined ? '' : `<w:pPr><w:outlineLvl w:val="${outline}"/></w:pPr>`}</w:style>`;
    const targets = [
        ...Array.from({ length: 9 }, (_, i) => wordParagraph(`Heading ${i + 1}`, `Heading${i + 1}`)),
        wordParagraph('Title', 'Title'),
        wordParagraph('Subtitle', 'Subtitle'),
        wordParagraph('Based on Heading1', 'Based'),
        wordParagraph('Direct 9 on Heading1', 'Heading1', 9),
        wordParagraph('Localized ID named heading 1', 'Kop1'),
        wordParagraph('Spaced style ID', 'Heading 1'),
        wordParagraph('Case mix style ID', 'hEaDiNg2'),
        wordParagraph('Heading10', 'Heading10'),
        wordParagraph('Direct outline level 8', undefined, 8),
        wordParagraph('Direct outline level 9', undefined, 9),
        wordParagraph('Style outline level 1', 'CustomOutline'),
        wordParagraph('Inherited outline level 1', 'InheritedOutline'),
        wordParagraph('Direct 9 on inherited outline level 1', 'InheritedOutline', 9),
        wordParagraph('Style outline 9 on builtin', 'Heading2'),
        wordParagraph('Direct outline zero on Heading3', 'Heading3', 0),
        wordParagraph('', 'Heading3'),
        wordParagraph('A body paragraph after an empty heading.'),
    ];
    const file = await fixture(onTestFinished, false, false, targets, styles => styles
        .replaceAll(/<w:outlineLvl\b[^>]*\/>/gu, '')
        .replace(/(<w:style w:type="paragraph" w:styleId="Heading2">.*?<w:pPr>)/u, '$1<w:outlineLvl w:val="9"/>')
        .replace('</w:styles>', extra('Based', 'Derived', 'Heading1') + extra('Kop1', 'heading 1') +
            extra('Heading 1', 'Spaced') + extra('hEaDiNg2', 'Case mix') + extra('Heading10', 'Heading ten') +
            extra('CustomOutline', 'Custom Outline', undefined, 1) + extra('InheritedOutline', 'Inherited Outline', 'CustomOutline') + '</w:styles>'));
    const read = await file.inspect();
    if (read.kind !== 'inspected') throw new Error('Expected word outline');
    const browser = await readPageParagraphs(file.original);
    expect(browser.flatMap(({ paraId, text, outlineLevel }) => outlineLevel == null ? [] : [{
        paragraph: docxParagraphIndex(paraId), text, level: outlineLevel + 1,
    }])).toEqual(read.outline);
    const fromPage = wordParagraphName(browser, docxParagraphAt(file.address.place.paragraph).paraId);
    expect(fromPage).toEqual({ nth: 3, of: 3, heading: 'Direct outline zero on Heading3' });
    expect(read.operationPlace).toMatchObject({ shownAs: { paragraph: 3, under: 'Direct outline zero on Heading3' } });
}, 30_000);

test('inspects neighboring root paragraphs and edits the selected duplicate through the native engine', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false);
    const { originalText, replacement } = file;
    expect(await file.inspect()).toMatchObject({ kind: 'inspected', outline: [], paragraphs: [
        { paragraph: 0, text: originalText }, { paragraph: 1, text: originalText }, { paragraph: 2, text: '' },
    ], operationPlace: { format: 'docx', paragraphNumber: 2, text: originalText } });
    await expect(file.edit({ ...file.address, place: { ...file.address.place, text: 'wrong edition' } })).rejects.toMatchObject({ code: 'STALE_TARGET', message: expect.stringMatching(/given as its present content/u) });
    expect(file.opened()).toEqual(file.original);
    const applied = await file.edit();
    expect(applied).toMatchObject({ kind: 'edited', change: {
        notices: ['tracked_marks_present'], changes: [{ place: file.address.place, before: originalText, after: replacement }],
    } });
    if (applied.kind !== 'edited') throw new Error('Expected the edited Word change');
    const changed = file.opened();
    expect(await file.reopenReview(digest(changed))).toMatchObject({ kind: 'review', state: 'prepared',
        change: { changeId: applied.change.changeId },
    });
    expect(await file.review(applied.change.changeId)).toMatchObject({ kind: 'review', state: 'prepared', change: {
        before: { sha256: digest(file.original) }, after: { sha256: digest(changed) },
        changes: [{ place: file.address.place, before: originalText, after: replacement }],
    } });
    expect(await file.follow(applied.change.changeId, { kind: 'undo' })).toMatchObject({ kind: 'undone' });
    expect(digest(file.opened())).toBe(digest(file.original));
    expect(await file.reopenReview(digest(file.opened()))).toEqual({ kind: 'no_review' });
    const reapplied = await file.edit();
    if (reapplied.kind !== 'edited') throw new Error('Expected the second edited Word change');
    const kept = file.opened();
    expect(await file.follow(reapplied.change.changeId, { kind: 'keep' })).toEqual({ kind: 'kept' });
    expect(digest(file.opened())).toBe(digest(kept));
    await expect(file.inspect()).rejects.toMatchObject({ code: 'STALE_TARGET' });
    const { sha256: _, ...unread } = file.address;
    expect(await file.inspect(unread)).toMatchObject({
        address: { sha256: digest(kept), place: { paragraph: 1, text: replacement } }, paragraphs: [{ text: originalText }, { text: replacement }, { text: '' }],
    });
    expect(await file.inspect({ ...file.address, sha256: digest(kept), place: { ...file.address.place, text: replacement } }))
        .toMatchObject({ paragraphs: [{ paragraph: 0, text: originalText }, { paragraph: 1, text: replacement }, { paragraph: 2, text: '' }] });
    const id = reapplied.change.changeId;
    const reopened = await file.reopenReview(digest(kept));
    expect(reopened).toEqual({ kind: 'no_review',
        trackedCopy: { changeId: id, afterSha256: digest(kept), hadPriorRevisions: true },
    });
    expect(await file.reopenReview(digest(kept), id)).toEqual(reopened);
    if (reopened.kind !== 'no_review' || !reopened.trackedCopy) throw new Error('Expected the kept copy option');
    const pair = await file.copyPair(reopened.trackedCopy.changeId, reopened.trackedCopy.afterSha256);
    if (pair.kind !== 'docx_copy_pair') throw new Error('Expected the retained exact Word pair');
    expect(digest(Buffer.from(pair.beforeBase64, 'base64'))).toBe(digest(file.original));
    expect(digest(Buffer.from(pair.afterBase64, 'base64'))).toBe(digest(kept));
    await expect(file.copyPair(id, digest(kept), { accountId: 'other-account' })).rejects.toMatchObject({ code: 'office_change_not_found' });
    await expect(file.copyPair(id, digest(kept), requesterAccount, true)).rejects.toMatchObject({ code: 'access_denied' });
    await expect(file.copyPair(id, digest(file.original))).rejects.toMatchObject({ code: 'STALE_TARGET' });

    file.replaceFromOutside(await readFile(new URL('./fixtures/word-native-section-loss.docx', import.meta.url)));
    expect(await file.reopenReview(digest(file.opened()))).toEqual({ kind: 'no_review' });
}, 30_000);

test('reopens the second kept Word change with its own Before', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false);
    const first = await file.edit();
    if (first.kind !== 'edited') throw new Error('Expected the first edited Word change');
    const beforeSecond = file.opened();
    await expect(file.follow(first.change.changeId, { kind: 'keep' })).resolves.toEqual({ kind: 'kept' });

    const second = await file.edit({ ...file.address, sha256: digest(beforeSecond),
        place: { ...file.address.place, paragraph: 0 } });
    if (second.kind !== 'edited') throw new Error('Expected the second edited Word change');
    const afterSecond = file.opened();
    const afterSha256 = digest(afterSecond);
    expect(await file.reopenReview(afterSha256)).toMatchObject({
        kind: 'review', state: 'prepared', change: { changeId: second.change.changeId },
    });
    await expect(file.follow(second.change.changeId, { kind: 'keep' })).resolves.toEqual({ kind: 'kept' });

    const reopened = await file.reopenReview(afterSha256);
    expect(reopened).toMatchObject({
        kind: 'no_review', trackedCopy: { changeId: second.change.changeId, afterSha256 },
    });
    if (reopened.kind !== 'no_review' || !reopened.trackedCopy) throw new Error('Expected the second kept copy option');
    await expect(file.copyPair(reopened.trackedCopy.changeId, reopened.trackedCopy.afterSha256)).resolves.toEqual({
        kind: 'docx_copy_pair',
        beforeBase64: Buffer.from(beforeSecond).toString('base64'),
        afterBase64: Buffer.from(afterSecond).toString('base64'),
    });
}, 30_000);

test('requires a selected Workspace Word review when two unresolved changes saved identical bytes', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false);
    const final = file.original;
    const finalSha256 = digest(final);
    const first = '00000000-0000-0000-0000-000000000001';
    const second = '00000000-0000-0000-0000-000000000002';
    // Both unresolved reviews describe the current DOCX but point to distinct Before documents.
    const prepareReview = async (changeId: string, previous: string) => {
        const documentPart = 'word/document.xml';
        const parts = unzipSync(final);
        parts[documentPart] = strToU8(strFromU8(parts[documentPart]!).replace('before', previous));
        const before = zipSync(parts);
        const change: OfficeChange = {
            changeId,
            source: file.address.source,
            before: { sha256: digest(before) },
            after: { sha256: finalSha256 },
            changes: [{ place: file.address.place, label: file.address.label, before: previous, after: 'before' }],
            consequences: [],
            notices: [],
        };
        const directory = join(file.keptDirectory, changeId);
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'change.json'), JSON.stringify(change));
        await writeFile(join(directory, 'before.docx'), before);
        return before;
    };
    const firstBefore = await prepareReview(first, 'first');
    expect(await file.reopenReview(finalSha256)).toMatchObject({
        kind: 'review', trackedCopy: { changeId: first, afterSha256: finalSha256 },
    });
    const secondBefore = await prepareReview(second, 'second');
    expect(digest(firstBefore)).not.toBe(digest(secondBefore));

    expect(await file.reopenReview(finalSha256)).toEqual({ kind: 'no_review' });
    for (const id of [second, first]) {
        expect(await file.reopenReview(finalSha256, id)).toMatchObject({
            kind: 'review', trackedCopy: { changeId: id, afterSha256: finalSha256 },
        });
        expect(await file.follow(id, { kind: 'keep' })).toEqual({ kind: 'kept' });
    }

    for (const [id, before] of [[second, secondBefore], [first, firstBefore]] as const) {
        expect(await file.reopenReview(finalSha256, id)).toEqual({
            kind: 'no_review', trackedCopy: { changeId: id, afterSha256: finalSha256, hadPriorRevisions: false },
        });
        expect(await file.copyPair(id, finalSha256)).toEqual({
            kind: 'docx_copy_pair',
            beforeBase64: Buffer.from(before).toString('base64'),
            afterBase64: Buffer.from(final).toString('base64'),
        });
    }
    expect(await file.reopenReview(finalSha256)).toEqual({ kind: 'no_review' });
});

test('reports TOC and prior revisions without a section-change notice', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, true);
    const result = await file.edit();
    expect(result).toMatchObject({ kind: 'edited', change: {
        notices: ['table_of_contents_present', 'tracked_marks_present'],
    } });
    if (result.kind !== 'edited') throw new Error('Expected a published Word edition');
    expect(result.change.after.sha256).toBe(digest(file.opened()));
    expect(await file.review(result.change.changeId)).toMatchObject({ kind: 'review', state: 'prepared',
        change: { notices: ['table_of_contents_present', 'tracked_marks_present'] } });
    expect(await file.follow(result.change.changeId, { kind: 'undo' })).toMatchObject({ kind: 'undone' });
    expect(digest(file.opened())).toBe(digest(file.original));
    expect(await file.edit(file.address, false)).toMatchObject({ kind: 'edited',
        change: { notices: ['table_of_contents_present', 'tracked_marks_present'] } });
}, 30_000);

test('edits the exact kept Word revision through the Artifact actions, and Undo restores its History version', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const address = { ...file.address, source: file.artifactSource };
    expect(await file.inspect(address)).toMatchObject({ kind: 'inspected', paragraphs: [
        { paragraph: 0, text: file.originalText }, { paragraph: 1, text: file.originalText }, { paragraph: 2, text: '' },
    ] });
    await expect(file.edit({ ...address, sha256: '0'.repeat(64) })).rejects.toMatchObject({
        code: 'STALE_TARGET', message: 'The file has changed since it was read, so it stays as it is.' });
    expect(file.editions.size).toBe(1);
    const edited = await file.edit(address);
    if (edited.kind !== 'edited') throw new Error('Expected the edited revision');
    expect(edited.change).toMatchObject({
        source: { ...file.artifactSource, revision: '7' },
        before: { revision: '6', sha256: digest(file.original) },
        after: { revision: '7', sha256: digest(file.editions.get(7)!) },
    });
    expect(file.headers.get(7)).toEqual({ title: 'Returned Word letter', officeWordReview: {
        changeId: edited.change.changeId, source: file.artifactSource, before: edited.change.before,
        after: { sha256: digest(file.editions.get(7)!) }, changes: [], consequences: [], notices: [],
    } });
    // A public link serves this header, so it holds none of the letter's words.
    expect(JSON.stringify(file.headers.get(7))).not.toContain(file.originalText);
    const newAddress = { ...address, source: { ...file.artifactSource, revision: '7' }, sha256: edited.change.after.sha256,
        place: { ...address.place, text: file.replacement } };
    expect(await file.inspect(newAddress)).toMatchObject({ paragraphs: [
        { paragraph: 0, text: file.originalText }, { paragraph: 1, text: file.replacement }, { paragraph: 2, text: '' },
    ] });
    await expect(file.edit(address)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(file.editions.size).toBe(2);
    file.editions.delete(6);
    expect(await file.reopen(edited.change.source, edited.change.after.sha256)).toMatchObject({ kind: 'review', state: 'prepared',
        change: { notices: ['tracked_marks_present', 'earlier_version_gone'] },
    });
    await expect(file.follow(edited.change.changeId, { kind: 'undo' })).rejects.toMatchObject({ code: 'not_found' });
    expect(file.editions.size).toBe(1);
    file.editions.set(6, file.original);
    expect(await file.follow(edited.change.changeId, { kind: 'undo' })).toMatchObject({ kind: 'undone', change: {
        source: { ...file.artifactSource, revision: '8' },
    } });
    expect(file.editions.get(8)).toEqual(file.original);
    expect(file.headers.get(8)).toEqual(file.headers.get(7));
    expect(file.editions.get(7)).not.toEqual(file.original);
    const repeated = await file.edit({ ...address, source: { ...file.artifactSource, revision: '8' } });
    if (repeated.kind !== 'edited') throw new Error('Expected the reapplied edit');
    expect(await file.follow(repeated.change.changeId, { kind: 'keep' })).toEqual({ kind: 'kept' });
    const afterSha256 = repeated.change.after.sha256;
    expect(await file.reopen(repeated.change.source, afterSha256)).toEqual({ kind: 'no_review' });
    file.editions.delete(8);
    expect(await file.reopen(repeated.change.source, afterSha256)).toEqual({ kind: 'no_review', notices: ['earlier_version_gone'] });
}, 30_000);


test('recovers the exact edited edition after the Artifact update reply is lost', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    file.loseNextUpdateReply();
    const address = { ...file.address, source: file.artifactSource };
    await expect(file.edit(address)).rejects.toMatchObject({ code: 'action_outcome_unknown' });
    const bytes = file.editions.get(7)!;
    const result = await file.reopen({ ...file.artifactSource, revision: '7' }, digest(bytes));
    expect(result).toMatchObject({ kind: 'review', state: 'prepared', change: {
        after: { revision: '7', sha256: digest(bytes) },
    } });
    if (result.kind !== 'review' || !result.change) throw new Error('Expected the recovered review');
    await expect(file.follow(result.change.changeId, { kind: 'applyAgain' })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(file.editions.size).toBe(2);
    expect(await file.follow(result.change.changeId, { kind: 'undo' })).toMatchObject({ kind: 'undone' });
    expect(file.editions.get(8)).toEqual(file.original);
}, 30_000);

test.for(['keep', 'undo', 'leave'] as const)('keeps the lost Word draft for explicit recovery and cleans it up on %s', async (settle, { onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const changeId = 'c0d26c15-0154-4595-9d18-f0000e518733';
    file.loseNextUpdateReply('before');
    await expect(file.edit({ ...file.address, source: file.artifactSource }, true, changeId))
        .rejects.toMatchObject({ code: 'action_outcome_unknown' });
    await expect(file.reopen(file.artifactSource, file.address.sha256)).resolves.toMatchObject({
        kind: 'review', state: 'original', change: { changeId },
    });
    expect([...file.editions.values()]).toEqual([file.original]);
    const staged = join(file.keptDirectory, changeId, 'after');
    const prepared = file.preparedBytes()!;
    expect(prepared).not.toEqual(file.original);
    expect(await readFile(staged)).toEqual(Buffer.from(prepared));
    if (settle !== 'leave') {
        await expect(file.follow(changeId, { kind: 'applyAgain' })).resolves.toMatchObject({
            kind: 'edited', change: { after: { revision: '7', sha256: digest(prepared) } },
        });
        expect([...file.editions.values()]).toEqual([file.original, prepared]);
        await expect(file.reopen({ ...file.artifactSource, revision: '7' }, digest(prepared)))
            .resolves.toMatchObject({ kind: 'review', state: 'prepared', change: { changeId } });
    }
    await expect(file.follow(changeId, { kind: settle === 'undo' ? 'undo' : 'keep' }))
        .resolves.toMatchObject({ kind: settle === 'undo' ? 'undone' : 'kept' });
    await expect(readFile(staged)).rejects.toMatchObject({ code: 'ENOENT' });
    expect([...file.editions.values()]).toEqual(settle === 'leave' ? [file.original]
        : settle === 'undo' ? [file.original, prepared, file.original] : [file.original, prepared]);
}, 30_000);

test.for(['before', 'after'] as const)('rechecks the kept edition when Apply again itself loses the reply %s the write', async (when, { onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const changeId = 'c0d26c15-0154-4595-9d18-f0000e518733';
    file.loseNextUpdateReply('before');
    await expect(file.edit({ ...file.address, source: file.artifactSource }, true, changeId))
        .rejects.toMatchObject({ code: 'action_outcome_unknown' });
    const prepared = file.preparedBytes()!;

    file.loseNextUpdateReply(when);
    await expect(file.follow(changeId, { kind: 'applyAgain' })).rejects.toMatchObject({ code: 'action_outcome_unknown', data: { effectAttempted: true } });
    if (when === 'before') {
        expect([...file.editions.values()]).toEqual([file.original]);
        await expect(file.reopen(file.artifactSource, file.address.sha256))
            .resolves.toMatchObject({ kind: 'review', state: 'original', change: { changeId } });
        await expect(file.follow(changeId, { kind: 'applyAgain' })).resolves.toMatchObject({ kind: 'edited' });
    }

    await expect(file.reopen({ ...file.artifactSource, revision: '7' }, digest(prepared)))
        .resolves.toMatchObject({ kind: 'review', state: 'prepared', change: { changeId } });
    await expect(file.follow(changeId, { kind: 'applyAgain' })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect([...file.editions.values()]).toEqual([file.original, prepared]);
    await expect(file.follow(changeId, { kind: 'keep' })).resolves.toMatchObject({ kind: 'kept' });
    await expect(readFile(join(file.keptDirectory, changeId, 'after'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 30_000);

test('keeps the original and the prepared Word bytes when the Artifact update is aborted', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const changeId = 'c0d26c15-0154-4595-9d18-f0000e518733';
    const controller = new AbortController();
    file.abortNextUpdate(controller);
    await expect(file.edit({ ...file.address, source: file.artifactSource }, true, changeId, undefined, controller.signal)).rejects.toBeDefined();
    expect(controller.signal.aborted).toBe(true);
    expect([...file.editions.values()]).toEqual([file.original]);
    await expect(file.reopen(file.artifactSource, file.address.sha256))
        .resolves.toMatchObject({ kind: 'review', state: 'original', change: { changeId } });
    await expect(file.follow(changeId, { kind: 'applyAgain' })).resolves.toMatchObject({ kind: 'edited' });
    expect([...file.editions.values()]).toEqual([file.original, file.preparedBytes()]);
}, 30_000);

test('shows a newer Word edition as changed and refuses Apply again from the older page', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const changeId = 'c0d26c15-0154-4595-9d18-f0000e518733';
    file.loseNextUpdateReply('before');
    await expect(file.edit({ ...file.address, source: file.artifactSource }, true, changeId))
        .rejects.toMatchObject({ code: 'action_outcome_unknown' });
    // The competing edition has the same bytes as the original. Its revision still wins.
    const newer = file.addEdition(file.original);
    await expect(file.follow(changeId, { kind: 'applyAgain' })).rejects.toMatchObject({ code: 'version_mismatch' });
    await expect(file.reopen(newer, file.address.sha256)).resolves.toMatchObject({
        kind: 'review', state: 'changed', change: { changeId },
    });
    expect([...file.editions.values()]).toEqual([file.original, file.original]);
    await expect(file.follow(changeId, { kind: 'keep' })).resolves.toMatchObject({ kind: 'kept' });
    await expect(readFile(join(file.keptDirectory, changeId, 'after'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 30_000);

test('does not keep a prepared Word file when the update was refused before any effect', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    file.refuseNextUpdate();
    await expect(file.edit({ ...file.address, source: file.artifactSource }, true))
        .rejects.toMatchObject({ code: 'access_denied' });
    await expect(file.reopen(file.artifactSource, file.address.sha256)).resolves.toEqual({ kind: 'no_review' });
    expect(await readdir(file.keptDirectory)).toEqual([]);
    expect(file.editions.size).toBe(1);
}, 30_000);

test('does not recover a lost Word save from another change at the exact next revision with identical bytes', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const changeId = 'c0d26c15-0154-4595-9d18-f0000e518733';
    file.loseNextUpdateReply();
    await expect(file.edit({ ...file.address, source: file.artifactSource }, true, changeId))
        .rejects.toMatchObject({ code: 'action_outcome_unknown' });
    // Model the Artifact owner's winning update after our request lost its reply.
    const header = file.headers.get(7)!;
    expect(header.officeWordReview).toMatchObject({ changeId });
    file.headers.set(7, { ...header, officeWordReview: Object.assign({}, header.officeWordReview, {
        changeId: '4a3c6b8f-b8d0-41f0-be6c-83859548bc75',
    }) });
    const sha256 = digest(file.editions.get(7)!);
    await expect(file.reopen({ ...file.artifactSource, revision: '7' }, sha256)).resolves.toMatchObject({ kind: 'review', state: 'changed' });
    await expect(file.review(changeId)).resolves.toMatchObject({ kind: 'review', state: 'changed' });
    await expect(file.follow(changeId, { kind: 'undo' })).rejects.toMatchObject({ code: 'office_change_not_found' });
    expect(file.editions.size).toBe(2);
}, 30_000);

test('does not attach a lost reply to a later Word edition with identical bytes', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    file.loseNextUpdateReply();
    await expect(file.edit({ ...file.address, source: file.artifactSource })).rejects.toMatchObject({ code: 'action_outcome_unknown' });
    const editedBytes = file.editions.get(7)!;
    const later = file.addEdition(editedBytes);
    await expect(file.reopen(later, digest(editedBytes))).resolves.toMatchObject({ kind: 'review', state: 'changed' });
}, 30_000);

test('refuses Word Retry on a later edition whose bytes match Before', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const edited = await file.edit({ ...file.address, source: file.artifactSource });
    if (edited.kind !== 'edited') throw new Error('Expected the edited revision');
    file.addEdition(file.original);
    await expect(file.follow(edited.change.changeId, { kind: 'applyAgain' })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(file.editions.size).toBe(3);
}, 30_000);

test.for(['keep', 'undo'] as const)('settling a later Word edit with %s also clears an older unanswered draft', async (kind, { onTestFinished }) => {
    const file = await fixture(onTestFinished, false, true);
    const address = { ...file.address, source: file.artifactSource };
    const draftId = 'c056af94-15e6-40d8-ac22-483482cb8675';
    const savedId = 'c0fa0b0b-40cb-487d-bc74-bc66e33c935f';
    file.loseNextUpdateReply('before');
    await expect(file.edit(address, true, draftId)).rejects.toMatchObject({ code: 'action_outcome_unknown' });
    await expect(file.edit(address, true, savedId)).resolves.toMatchObject({ kind: 'edited' });
    const reopened = () => {
        const version = Math.max(...file.editions.keys());
        return file.reopen({ ...file.artifactSource, revision: String(version) }, digest(file.editions.get(version)!));
    };
    await expect(reopened()).resolves.toMatchObject({ kind: 'review', state: 'prepared', change: { changeId: savedId } });
    await expect(file.follow(savedId, { kind })).resolves.toMatchObject({ kind: kind === 'undo' ? 'undone' : 'kept' });
    await expect.soft(reopened()).resolves.toMatchObject({ kind: 'no_review' });
    await expect(readFile(join(file.keptDirectory, draftId, 'after'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 30_000);
