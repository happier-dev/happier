import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate, manifest } from '../../src/manifest.js';
import { OFFICE_ACTION_IDS } from '../../src/office/officeActionIds.js';

const execute = promisify(execFile);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const requesterAccount = { accountId: 'word-requester' };

async function fixture(onCleanup: (callback: () => Promise<void>) => void, losesSectionNote: boolean) {
    const root = await mkdtemp(join(tmpdir(), 'happier-office-word-'));
    onCleanup(() => rm(root, { force: true, recursive: true }));
    const source = { kind: 'workspaceFile', workspaceId: 'word-project', machineId: 'word-machine', path: 'example.docx' } as const;
    const zip = unzipSync(await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url)));
    const xml = strFromU8(zip['word/document.xml']!);
    const paragraph = xml.match(/<w:p>.*?<\/w:p>/u)?.[0];
    if (!paragraph?.includes('Trial sentence ')) throw new Error('Word test fixture has changed');
    const updated = xml.replace(paragraph, paragraph + paragraph).replaceAll(/<w:sectPrChange\b.*?<\/w:sectPrChange>/gu, '');
    zip['word/document.xml'] = strToU8(updated.replace(/<w:sectPr w:rsidR=/u,
        '<w:p><w:ins w:id="99" w:author="Earlier"><w:r><w:t>tracked</w:t></w:r></w:ins></w:p><w:sectPr w:rsidR='));
    const original = losesSectionNote
        ? await readFile(new URL('./fixtures/word-native-section-loss.docx', import.meta.url))
        : zipSync(zip);
    let opened: Uint8Array = original;
    const documents = new Map<string, Uint8Array>();
    const originalText = losesSectionNote ? 'Duplicate before.' : 'Trial sentence before.';
    const replacement = originalText.replace('before', 'after');
    const place = { format: 'docx', paragraph: 1, text: originalText } as const;
    const address = { v: 1, source, sha256: digest(original), place, label: 'Second paragraph' } as const;
    const services = {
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
    const inspect = (edition = address) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address: edition }, { requesterAccount, surface: 'ui' });
    const edit = (edition: Parameters<typeof inspect>[0] = address, forAgent = true) => kit.invokeAction(OFFICE_ACTION_IDS.edit, {
        address: edition, operations: [{ kind: 'replaceText', place: edition.place, text: replacement }],
    }, { requesterAccount, agentCaller: forAgent, surface: forAgent ? 'agent' : 'ui', sessionId: 'word-agent' });
    const review = (changeId: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { changeId }, { requesterAccount, surface: 'ui' });
    const follow = (changeId: string, operation: object) => kit.invokeAction(OFFICE_ACTION_IDS.edit, { changeId, operation }, { requesterAccount, surface: 'ui' });
    const reopenReview = (afterSha256: string) => kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source, observedSha256: afterSha256 },
        { requesterAccount, surface: 'ui' });
    return { address, inspect, edit, review, follow, original, originalText, replacement, opened: () => opened, reopenReview };
}

test('inspects neighboring root paragraphs and edits the selected duplicate through the native engine', async ({ onTestFinished }) => {
    const file = await fixture(onTestFinished, false);
    const { originalText, replacement } = file;
    expect(await file.inspect()).toMatchObject({ kind: 'inspected', outline: [], paragraphs: [
        { paragraph: 0, text: originalText }, { paragraph: 1, text: originalText }, { paragraph: 2, text: '' },
    ] });
    await expect(file.edit({ ...file.address, place: { ...file.address.place, text: 'wrong edition' } })).rejects.toMatchObject({ code: 'STALE_TARGET' });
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
    const reapplied = await file.edit();
    if (reapplied.kind !== 'edited') throw new Error('Expected the second edited Word change');
    const kept = file.opened();
    expect(await file.follow(reapplied.change.changeId, { kind: 'keep' })).toEqual({ kind: 'kept' });
    expect(digest(file.opened())).toBe(digest(kept));
    await expect(file.inspect()).rejects.toMatchObject({ code: 'STALE_TARGET' });
    expect(await file.inspect({ ...file.address, sha256: digest(kept), place: { ...file.address.place, text: replacement } }))
        .toMatchObject({ paragraphs: [{ paragraph: 0, text: originalText }, { paragraph: 1, text: replacement }, { paragraph: 2, text: '' }] });
    expect(await file.reopenReview(digest(kept))).toEqual({ kind: 'no_review' });
}, 30_000);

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
