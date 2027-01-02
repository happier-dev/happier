import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';

import english from '../../src/i18n/en.json' with { type: 'json' };
import french from '../../src/i18n/fr.json' with { type: 'json' };
import { useDocumentPreviewCopy } from '../../src/ui/copy.js';
import { OfficePictureWords } from '../../src/ui/office/OfficePictureWords.js';
import { pictureProblemWords } from '../../src/ui/office/pictureProblemWords.js';

import { OFFICE_ACTION_REFS } from '../../src/office/officeActionIds.js';
import { readPictureBefore } from '../../src/office/page/readPictureBefore.js';
import { useDeckPictures, type DeckPictureOptions } from '../../src/office/page/useDeckPictures.js';

const source = { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'deck.pptx' } as const;
const place = { format: 'pptx', slide: 1, shapeId: 'slide:1:257:shape:4' } as const;
const operationPlace = { format: 'pptx', slideNumber: 2, shapeId: place.shapeId, picture: '1 · Original description' };
const sha256 = 'a'.repeat(64);
const changeId = 'c0d0e0f0-1234-1234-1234-123456789012';

test('reads the original picture, sends both picture sources, and joins only the waiting change', async ({ onTestFinished }) => {
    const dom = new JSDOM();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    const root = createRoot(document.createElement('div'));
    onTestFinished(async () => {
        await act(async () => root.unmount());
        dom.window.close();
        vi.unstubAllGlobals();
    });
    const base64 = (await readFile(new URL('./fixtures/new.png', import.meta.url))).toString('base64');
    let response: unknown = { kind: 'edited', change: { changeId } };
    let refusal: Error | undefined;
    const executeAction = vi.fn<DeckPictureOptions['host']['executeAction']>(async (ref, input) => {
        if (ref !== OFFICE_ACTION_REFS.inspect) {
            const refused = refusal;
            refusal = undefined;
            if (refused) throw refused;
            return response;
        }
        if (input && typeof input === 'object' && 'address' in input) return { kind: 'inspected', address: { v: 1, source, sha256, place, label: 'Slide 2, the picture' },
            picture: { description: 'Original description', replaceable: true }, operationPlace };
        return { kind: 'picture_before', contentType: 'image/png', base64 };
    });
    const pickWorkspaceFile = vi.fn<NonNullable<DeckPictureOptions['host']['pickWorkspaceFile']>>()
        .mockResolvedValueOnce({ kind: 'cancelled' })
        .mockResolvedValueOnce({ kind: 'picked', relativePath: 'images/old.png' });
    const onEdited = vi.fn(async () => {});
    let options: DeckPictureOptions = {
        host: { executeAction, pickWorkspaceFile, readOpenableContent: vi.fn() },
        file: { source, onEdited }, signal: new AbortController().signal,
        content: { status: 'ready', sha256 }, name: () => 'Slide 2, the picture',
        review: { index: 0, state: 'prepared', change: {
            source, changeId, before: { sha256: 'b'.repeat(64) }, after: { sha256 },
            changes: [{ place, part: 'picture' }], consequences: [],
        } },
    };
    let view!: ReturnType<typeof useDeckPictures>;
    function Probe() { view = useDeckPictures(options); return null; }
    await act(async () => root.render(createElement(Probe)));
    await vi.waitFor(() => expect(view.before?.type).toBe('image/png'));
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.inspect, { changeId, pictureBefore: place, source }, expect.anything());
    await act(async () => view.fromFiles(place));
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(view.problem).toBeNull();
    await act(async () => view.fromFiles(place));
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.edit, {
        address: { v: 1, source, place, sha256, label: 'Slide 2, the picture' },
        operations: [{ kind: 'replacePicture', place: operationPlace, image: { path: 'images/old.png' } }],
    }, expect.anything());
    await act(async () => view.describe(place, 'Kept formatting'));
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.edit, {
        address: { v: 1, source, place, sha256, label: 'Slide 2, the picture' }, joins: changeId,
        operations: [{ kind: 'replacePicture', place: operationPlace, description: 'Kept formatting' }],
    }, expect.anything());
    expect(onEdited).toHaveBeenCalledTimes(2);
    options = { ...options, review: null };
    await act(async () => root.render(createElement(Probe)));
    expect(view.before).toBeNull();
    await expect(view.description(place)).resolves.toBe('Original description');
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.inspect, {
        address: { v: 1, source, place, sha256, label: 'Slide 2, the picture' },
    }, expect.anything());
    await act(async () => view.fromDevice(place, new File(['<svg/>'], 'input.png')));
    expect(view.problem).toEqual({ copy: 'officePage.pictureKind' });
    await act(async () => view.fromDevice(place, new File([Buffer.from(base64, 'base64')], 'input.png')));
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.edit, {
        address: { v: 1, source, place, sha256, label: 'Slide 2, the picture' },
        operations: [{ kind: 'replacePicture', place: operationPlace, image: { kind: 'sent', base64 } }],
    }, expect.anything());
    response = { kind: 'no_review' };
    await act(async () => {
        await expect(view.describe(place, 'A refused description')).rejects.toThrow();
    });
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.edit, {
        address: { v: 1, source, place, sha256, label: 'Slide 2, the picture' },
        operations: [{ kind: 'replacePicture', place: operationPlace, description: 'A refused description' }],
    }, expect.anything());
    expect(view.problem).toEqual({ copy: 'typing.notSaved' });

    const refusedWith = async (error: Error) => {
        refusal = error;
        await act(async () => view.fromDevice(place, new File([Buffer.from(base64, 'base64')], 'input.png')));
        return view.problem;
    };
    // As Happier answers while no computer can be reached: a translated sentence beside a general code.
    expect(await refusedWith(new PluginError({ code: 'unavailable', message: '6 machines can’t be reached.', retryable: false,
        details: { requestId: 'hosted:page:canonical:request-16' },
        diagnostics: [{ code: 'plugin_surface_action_projection_unavailable', severity: 'error' }] })))
        .toEqual({ words: '6 machines can’t be reached.' });
    expect(await refusedWith(new PluginError({ code: 'machine_offline' }))).toEqual({ copy: 'typing.unreachable' });
    expect(await refusedWith(new PluginError({ code: 'STALE_TARGET' }))).toEqual({ copy: 'typing.notSaved' });
    // The Action's own sentence is for the approval card and the Agent; the page has it in the person's language.
    expect(await refusedWith(new PluginError({ code: 'hash_mismatch', message: 'The file has changed since it was read.' })))
        .toEqual({ copy: 'typing.notSaved' });
    expect(await refusedWith(new PluginError({ code: 'unsupportedImage' }))).toEqual({ copy: 'officePage.pictureNotTaken' });
    // A chosen picture waits for its computer: the same press later needs no second choice.
    const edits = () => executeAction.mock.calls.filter(([ref]) => ref === OFFICE_ACTION_REFS.edit).map(([, input]) => input);
    expect(view.waitsAt(place)).toBe(false);
    // The App says why it turned a press away before sending it: the computer didn't answer, or the page isn't ready to send.
    expect(await refusedWith(new PluginError({ code: 'unavailable', message: 'unavailable', retryable: false,
        diagnostics: [{ code: 'plugin_surface_contributed_action_unavailable:machine_unavailable', severity: 'error' }] })))
        .toEqual({ copy: 'typing.unreachable' });
    expect(await refusedWith(new PluginError({ code: 'unavailable', message: 'unavailable', retryable: false,
        diagnostics: [{ code: 'plugin_surface_contributed_action_unavailable:interaction_disabled', severity: 'error' }] })))
        .toEqual({ copy: 'officePage.notSentYet' });
    expect(view.waitsAt({ ...place, text: 'any words' })).toBe(true);
    expect(view.waitsAt({ ...place, shapeId: 'slide:1:257:shape:5' })).toBe(false);
    refusal = new PluginError({ code: 'machine_offline' });
    await act(async () => view.again());
    expect(view.waitsAt(place)).toBe(true);
    response = { kind: 'edited', change: { changeId } };
    await act(async () => view.again());
    expect(edits().slice(-3)).toEqual(Array(3).fill(expect.objectContaining({ operations: [{ kind: 'replacePicture', place: operationPlace, image: { kind: 'sent', base64 } }] })));
    expect([view.waitsAt(place), view.problem]).toEqual([false, null]);
    const sent = edits().length;
    await act(async () => view.again());
    expect(edits()).toHaveLength(sent);
    pickWorkspaceFile.mockResolvedValueOnce({ kind: 'unavailable', reason: 'checkout_unavailable' });
    await act(async () => view.fromFiles(place));
    expect(view.problem).toEqual({ copy: 'typing.unreachable' });

    // No folder holds a kept deck, so the picked picture itself goes with the change.
    const kept = { kind: 'artifact', artifactId: 'kept-deck', revision: '2' } as const;
    options = { ...options, file: { source: kept, onEdited } };
    await act(async () => root.render(createElement(Probe)));
    pickWorkspaceFile.mockResolvedValueOnce({ kind: 'picked', relativePath: 'notes.txt', base64: Buffer.from('words').toString('base64') });
    await act(async () => view.fromFiles(place));
    expect(pickWorkspaceFile).toHaveBeenLastCalledWith({ signal: options.signal, content: true });
    expect(view.problem).toEqual({ copy: 'officePage.pictureKind' });
    // The App says why the computer didn't give the file; nothing was sent, so no change is called unsaved.
    pickWorkspaceFile.mockRejectedValueOnce(new PluginError({ code: 'download_too_large', message: 'File too large' }));
    await act(async () => view.fromFiles(place));
    expect(view.problem).toEqual({ words: 'File too large' });
    expect(edits()).toHaveLength(sent);
    pickWorkspaceFile.mockResolvedValueOnce({ kind: 'picked', relativePath: 'new.png', base64 });
    await act(async () => view.fromFiles(place));
    expect(edits().slice(sent)).toEqual([{
        address: { v: 1, source: kept, place, sha256, label: 'Slide 2, the picture' },
        operations: [{ kind: 'replacePicture', place: operationPlace, image: { kind: 'sent', base64 } }],
    }]);
    expect(view.problem).toBeNull();
});

test('reads only the earlier artifact edition and handles an expired history version', async () => {
    const bytes = await readFile(new URL('./fixtures/b.pptx', import.meta.url));
    const digest = createHash('sha256').update(bytes).digest('hex');
    const before = { ref: { kind: 'artifact', handle: 'older-body' }, revision: `artifact:2:${digest}` } as const;
    const readOpenableContent = vi.fn<DeckPictureOptions['host']['readOpenableContent']>()
        .mockResolvedValueOnce({ status: 'ready', revision: before.revision, content: { kind: 'base64', base64: bytes.toString('base64') } })
        .mockResolvedValueOnce({ status: 'unavailable' });
    const executeAction = vi.fn<DeckPictureOptions['host']['executeAction']>();
    const input = {
        host: { readOpenableContent, executeAction, before },
        change: { changeId, source: { kind: 'artifact', artifactId: 'artifact', revision: '3' }, before: { sha256: digest } },
        delta: { place: { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' }, part: 'picture' },
    } as const;
    expect((await readPictureBefore(input))?.type).toMatch(/^image\//);
    expect(readOpenableContent).toHaveBeenLastCalledWith({ ref: before.ref, expectedRevision: before.revision }, expect.anything());
    expect(await readPictureBefore(input)).toBeNull();
    expect(executeAction).not.toHaveBeenCalled();

    await readPictureBefore({ ...input, host: { readOpenableContent, executeAction } });
    expect(executeAction).toHaveBeenLastCalledWith(OFFICE_ACTION_REFS.inspect, {
        changeId, pictureBefore: input.delta.place,
    }, expect.anything());
});

const couldNotCheck = 'plugins.documentPreviews.officePage.couldNotCheck';

test.for([
    { operation: 'picture', code: 'action_outcome_unknown', sentence: french[couldNotCheck], canTryAgain: false },
    { operation: 'description', code: 'action_outcome_unknown', sentence: french[couldNotCheck], canTryAgain: false },
    { operation: 'picture', code: 'machine_offline', sentence: french['plugins.documentPreviews.typing.unreachable'], canTryAgain: true },
    { operation: 'picture', code: 'hash_mismatch', sentence: french['plugins.documentPreviews.typing.notSaved'], canTryAgain: false },
] as const)('shows the French page result for a kept $operation ($code)', async ({ operation, code, sentence, canTryAgain }, { onTestFinished }) => {
    const dom = new JSDOM();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(async () => {
        await act(async () => root.unmount());
        dom.window.close();
        vi.unstubAllGlobals();
    });

    const kept = { kind: 'artifact', artifactId: 'kept-deck', revision: '2' } as const;
    const failure = new PluginError(code === 'action_outcome_unknown'
        ? { code, effectAttempted: true, retryable: false, message: english[couldNotCheck] }
        : code === 'hash_mismatch' ? { code, message: 'The file has changed since it was read.' } : { code });
    const executeAction = vi.fn<DeckPictureOptions['host']['executeAction']>(async (ref, input) => {
        if (ref === OFFICE_ACTION_REFS.edit) throw failure;
        if (ref !== OFFICE_ACTION_REFS.inspect || !input || typeof input !== 'object' || !('address' in input)) throw new Error('Unexpected Action');
        return { kind: 'inspected', address: input.address, picture: { description: 'Un paysage', replaceable: true }, operationPlace };
    });
    const surface = createSurfaceContextFixture({ locale: 'fr', translations: french });
    const hostApi = { executeAction, readOpenableContent: vi.fn(), readResource: vi.fn(),
        watchContext: async () => ({ dispose() {} }) } as RenderContext['hostApi'];
    const signal = new AbortController().signal;
    let pictures!: ReturnType<typeof useDeckPictures>;
    const Page = defineUiSurface(() => {
        const copy = useDocumentPreviewCopy();
        pictures = useDeckPictures({ host: hostApi, file: { source: kept }, content: { status: 'ready', sha256 },
            review: null, signal, name: () => 'Une image' });
        if (operation === 'description') return <OfficePictureWords read={() => pictures.description(place)}
            onSave={text => pictures.describe(place, text)} onClose={() => {}} />;
        return <p role="status">{pictures.problem && pictureProblemWords(copy, pictures.problem)}</p>;
    });

    await act(async () => root.render(Page({ surface, hostApi, signal, plugin: { id: 'com.acme.fixture', version: '1' } })));
    if (operation === 'picture') {
        const bytes = await readFile(new URL('./fixtures/new.png', import.meta.url));
        await act(async () => pictures.fromDevice(place, new File([new Uint8Array(bytes)], 'input.png')));
    } else {
        const form = container.querySelector('form')!;
        await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
    }

    expect.soft(container.querySelector('[role="status"]')?.textContent).toBe(sentence);
    expect.soft(pictures.waitsAt(place)).toBe(canTryAgain);
    const writes = () => executeAction.mock.calls.filter(([ref]) => ref === OFFICE_ACTION_REFS.edit);
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.[1]).toMatchObject({ address: { source: kept }, operations: operation === 'picture'
        ? [{ kind: 'replacePicture', image: { kind: 'sent' } }] : [{ kind: 'replacePicture', description: 'Un paysage' }] });
    await act(async () => pictures.again());
    expect(writes()).toHaveLength(canTryAgain ? 2 : 1);
});
