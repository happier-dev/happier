import { useEffect, useRef, useState } from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { decodeBase64, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import type { OfficePlace, OfficeSource } from '../address.js';
import { OfficeInspectResultSchema } from '../contracts.js';
import { OFFICE_ACTION_REFS } from '../officeActionIds.js';
import type { PptxOperation } from '../pptx.js';
import { exactPptxShape, pptxReplacementImageMime, type PptxPicturePlace } from '../pptxPicture.js';
import { pictureCanWait, pictureProblem, type PictureProblem } from './pictureProblem.js';
import { readPictureBefore, type ArtifactPictureBefore, type PictureDelta } from './readPictureBefore.js';

type PictureOperation = Extract<PptxOperation, { kind: 'replacePicture' }>;

export type DeckPictureOptions = Readonly<{
    host: Pick<PluginUiHostApi, 'executeAction' | 'readOpenableContent'>
        & Partial<Pick<PluginUiHostApi, 'pickWorkspaceFile'>>;
    file: Readonly<{
        /** Absent for a file that is only there to read. */
        source?: OfficeSource;
        before?: ArtifactPictureBefore;
        onEdited?: (changeId: string) => void | Promise<void>;
    }>;
    content: { status: 'ready'; sha256: string } | { status: 'loading' | 'failed' };
    review: Readonly<{
        state: 'prepared' | 'original' | 'changed' | 'could_not_check';
        index: number;
        change?: {
            changeId: string; source: OfficeSource; before: { sha256: string }; after: { sha256: string };
            changes: readonly PictureDelta[]; consequences: readonly PictureDelta[];
        };
    }> | null;
    /** The change whose place is shown, when that is an earlier one than the page reviews. */
    earlier?: Readonly<{ change: { changeId: string; source: OfficeSource; before: { sha256: string } }; delta: PictureDelta }>;
    /** The picked picture as a person says it, for whoever is asked about the change. */
    name: (place: OfficePlace) => string;
    signal?: AbortSignal;
}>;

function pictureShape(place: OfficePlace) {
    const shape = exactPptxShape(place);
    if (!shape) throw new PluginError({ code: 'office_edit_unavailable' });
    return shape;
}

export function useDeckPictures({ host, file, content, review, earlier, name, signal }: DeckPictureOptions) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<PictureProblem | null>(null);
    /** The chosen picture while its computer doesn't answer. */
    const [waiting, setWaiting] = useState<PictureOperation | null>(null);
    const [previous, setPrevious] = useState<{ key: string; blob: Blob } | null>(null);
    const pending = useRef(false);
    const change = review?.change;
    const delta = change && review && [...change.changes, ...change.consequences][review.index];
    // The version named as the one before belongs to the page's own change.
    const shown = earlier ? { ...earlier, before: undefined } : { change, delta, before: file.before };
    const key = shown.change && shown.delta?.part === 'picture' ? JSON.stringify([shown.change.changeId, shown.change.before.sha256, shown.delta.place]) : null;
    const read = useRef({ host, ...shown });
    read.current = { host, ...shown };

    useEffect(() => {
        const { host, before, change, delta } = read.current;
        setPrevious(null);
        if (!key || !change || !delta || signal?.aborted) return;
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener('abort', abort, { once: true });
        void readPictureBefore({ host: { ...host, before }, change, delta, signal: controller.signal }).then(blob => {
            if (blob && !controller.signal.aborted) setPrevious({ key, blob });
        });
        return () => {
            controller.abort();
            signal?.removeEventListener('abort', abort);
        };
    }, [key, file.before?.ref.handle, file.before?.revision, signal]);

    function address(place: PptxPicturePlace) {
        signal?.throwIfAborted();
        if (!file.source || content.status !== 'ready') throw new PluginError({ code: 'office_edit_unavailable' });
        return { v: 1, source: file.source, place, sha256: content.sha256, label: name(place) };
    }

    /** The place as a change names it: with which picture stands there now. */
    async function writtenPlace(place: PptxPicturePlace) {
        const result = OfficeInspectResultSchema.parse(await host.executeAction(OFFICE_ACTION_REFS.inspect, { address: address(place) }, { signal }));
        if (result.kind !== 'inspected' || !('picture' in result)) throw new PluginError({ code: 'office_edit_unavailable' });
        // A picture that can't be changed has no such place. Its own reason says why.
        if (!result.operationPlace) throw new PluginError({ code: result.picture.reason ?? 'office_edit_unavailable' });
        return result.operationPlace;
    }

    async function send(operation: PictureOperation, joins?: string) {
        const result = await host.executeAction(OFFICE_ACTION_REFS.edit, {
            address: address(operation.place),
            operations: [{ ...operation, place: await writtenPlace(operation.place) }],
            ...(joins ? { joins } : {}),
        }, { signal });
        if (!result || typeof result !== 'object' || !('kind' in result) || result.kind !== 'edited'
            || !('change' in result) || !result.change || typeof result.change !== 'object'
            || !('changeId' in result.change) || typeof result.change.changeId !== 'string') throw new PluginError({ code: 'office_edit_unavailable' });
        await file.onEdited?.(result.change.changeId);
    }

    async function replace(operation: PictureOperation) {
        try {
            await send(operation);
        } catch (error) {
            setWaiting(pictureCanWait(pictureProblem(error)) ? operation : null);
            throw error;
        }
        setWaiting(null);
        setProblem(null);
    }

    /** The picture travels with the change: no folder of the deck holds it. */
    async function replaceWith(place: PptxPicturePlace, bytes: Uint8Array) {
        if (!pptxReplacementImageMime(bytes)) {
            setProblem({ copy: 'officePage.pictureKind' });
            return;
        }
        await replace({ kind: 'replacePicture', place, image: { kind: 'sent', base64: encodeBase64(bytes, 'base64') } });
    }

    async function edit(work: () => Promise<void>, reject = false) {
        if (pending.current || signal?.aborted) {
            if (reject) throw new PluginError({ code: 'office_edit_unavailable' });
            return;
        }
        pending.current = true;
        setBusy(true);
        try {
            await work();
        } catch (error) {
            if (!signal?.aborted) setProblem(pictureProblem(error));
            if (reject) throw error;
        } finally {
            pending.current = false;
            if (!signal?.aborted) setBusy(false);
        }
    }

    return {
        before: previous?.key === key ? previous.blob : null,
        busy,
        problem,
        /** Whether the picture somebody chose for this place still waits for its computer. */
        waitsAt(place: OfficePlace) {
            const shape = exactPptxShape(place);
            return waiting !== null && shape?.slide === waiting.place.slide && shape.shapeId === waiting.place.shapeId;
        },
        again() {
            return edit(async () => { if (waiting) await replace(waiting); });
        },
        async description(place: OfficePlace): Promise<string> {
            const result = await host.executeAction(OFFICE_ACTION_REFS.inspect, { address: address(pictureShape(place)) }, { signal });
            if (!result || typeof result !== 'object' || !('kind' in result) || result.kind !== 'inspected'
                || !('picture' in result) || !result.picture || typeof result.picture !== 'object'
                || !('description' in result.picture) || typeof result.picture.description !== 'string') throw new PluginError({ code: 'office_edit_unavailable' });
            return result.picture.description;
        },
        fromDevice(place: OfficePlace, picture: File) {
            return edit(async () => {
                setProblem(null);
                setWaiting(null);
                await replaceWith(pictureShape(place), new Uint8Array(await picture.arrayBuffer()));
            });
        },
        fromFiles(place: OfficePlace) {
            return edit(async () => {
                const shape = pictureShape(place);
                const kept = file.source?.kind === 'artifact';
                const choice = await host.pickWorkspaceFile?.({ signal, ...(kept ? { content: true } : {}) });
                if (choice?.kind === 'cancelled') return;
                setProblem(null);
                setWaiting(null);
                if (choice?.kind !== 'picked') {
                    setProblem({ copy: choice?.reason === 'checkout_unavailable' ? 'typing.unreachable' : 'typing.notSaved' });
                    return;
                }
                if (kept) await replaceWith(shape, decodeBase64(choice.base64 ?? '', 'base64'));
                else await replace({ kind: 'replacePicture', place: shape, image: { path: choice.relativePath } });
            });
        },
        describe(place: OfficePlace, description: string) {
            return edit(async () => {
                setProblem(null);
                if (review && (review.state !== 'prepared' || !change
                    || content.status !== 'ready' || content.sha256 !== change.after.sha256)) throw new PluginError({ code: 'office_edit_unavailable' });
                await send({ kind: 'replacePicture', place: pictureShape(place), description }, change?.changeId);
            }, true);
        },
    };
}
