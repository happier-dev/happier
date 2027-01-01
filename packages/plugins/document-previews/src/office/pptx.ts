import { rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import type { OfficePlace } from './address.js';
import type { BetterOffice } from './betterOffice.js';
import { rejectPassword } from './password.js';
import { inspectPptxPicture, PptxPictureError, pptxReplacementImageMime, readPptxPictureEdition, replacePptxPicture, slidesWithPictures, type PptxPictureEdition, type PptxPictureNotice, type PptxPicturePlace } from './pptxPicture.js';
import { editPptxText, inspectPptxText, type PptxTextOperation } from './pptxText.js';

export type PptxOperation =
    | ({ kind: 'replaceText' } & PptxTextOperation)
    | { kind: 'replacePicture'; place: PptxPicturePlace; image?: { path: string } | { kind: 'sent'; base64: string }; description?: string };

type PptxChange = { place: PptxPicturePlace; label: string; before: string; after: string; part?: 'picture' | 'pictureDescription';
    pictureBefore?: Readonly<{ part: string; slides?: readonly number[] }> };

export function mergePptxChanges<T extends { place: OfficePlace; after: unknown; part?: PptxChange['part']; pictureBefore?: PptxChange['pictureBefore'] }>(previous: readonly T[], next: readonly T[]): T[] {
    const changes = new Map<string, T>();
    for (const change of [...previous, ...next]) {
        if (change.place.format !== 'pptx') throw new PluginError({ code: 'office_format_unsupported' });
        const key = JSON.stringify([change.place.slide, change.place.shapeId]);
        const earlier = changes.get(key);
        if (!earlier) {
            changes.set(key, change);
            continue;
        }
        const part = earlier.part === 'picture' ? earlier.part : change.part;
        const pictureBefore = earlier.pictureBefore ?? change.pictureBefore;
        changes.set(key, { ...earlier, ...(part ? { part } : {}), ...(pictureBefore ? { pictureBefore } : {}), after: change.after });
    }
    return [...changes.values()];
}

/** Says of each replaced picture which slides of the changed file still show it. */
export async function namePictureSlides<T extends { pictureBefore?: PptxChange['pictureBefore'] }>(bytes: Uint8Array, changes: readonly T[]): Promise<T[]> {
    const showing = await slidesWithPictures(bytes, changes.flatMap(change => change.pictureBefore?.part ?? []));
    return changes.map(change => {
        if (!change.pictureBefore) return change;
        const { part } = change.pictureBefore;
        const slides = showing.get(part);
        return { ...change, pictureBefore: { part, ...(slides ? { slides } : {}) } };
    });
}

export async function inspectPptx(bytes: Uint8Array, place: PptxPicturePlace) {
    rejectPassword(bytes);
    try {
        const picture = await inspectPptxPicture({ bytes, place });
        if (picture.replaceable) return { kind: 'picture' as const, description: picture.description, replaceable: true, name: picture.name };
        if (picture.reason !== 'notAPicture') {
            if (picture.description === undefined) throw new PluginError({ code: picture.reason });
            return { kind: 'picture' as const, description: picture.description, replaceable: false, reason: picture.reason };
        }
        const text = await inspectPptxText(bytes, place);
        if (!text) throw new PluginError({ code: 'placeNotFound' });
        return { kind: 'text' as const, ...text };
    } catch (error) {
        if (error instanceof PptxPictureError) throw new PluginError({ code: error.code });
        throw error;
    }
}

type EditInput = Readonly<{
    bytes: Uint8Array;
    source: string;
    target: string;
    label: string;
    addressPlace?: PptxPicturePlace;
    operations: readonly PptxOperation[];
    edition?: PptxPictureEdition;
    signal?: AbortSignal;
    run: BetterOffice;
    readImage: (path: string) => Promise<Uint8Array>;
}>;

export async function editPptx(input: EditInput) {
    rejectPassword(input.bytes);
    let bytes = input.bytes;
    let edition = input.edition;
    const changes: PptxChange[] = [];
    const notices = new Set<PptxPictureNotice>();
    const stepInput = join(dirname(input.target), 'office-pptx-step.pptx');
    const stepOutput = join(dirname(input.target), 'office-pptx-engine.pptx');
    try {
        for (const operation of input.operations) {
            input.signal?.throwIfAborted();
            const { place } = operation;
            const label = input.addressPlace && input.addressPlace.shapeId !== place.shapeId ? place.shapeId : input.label;
            if (operation.kind === 'replaceText') {
                if (bytes !== input.bytes) await writeFile(stepInput, bytes, { mode: 0o600 });
                const result = await editPptxText({
                    bytes, source: bytes === input.bytes ? input.source : stepInput, target: stepOutput,
                    run: input.run, operation, signal: input.signal,
                });
                bytes = result.bytes;
                changes.push({ place, label, before: result.before, after: result.after });
                continue;
            }
            const source = operation.image;
            const image = source && ('path' in source ? await input.readImage(source.path) : decodeBase64(source.base64, 'base64'));
            if (image && !pptxReplacementImageMime(image)) throw new PluginError({ code: 'office_pptx_image_kind' });
            const result = await replacePptxPicture({ bytes, place, image: image && { bytes: image }, description: operation.description, edition });
            bytes = result.bytes;
            edition = result.edition;
            if (result.notices.includes('pictureEffectsRemoved')) notices.add('pictureEffectsRemoved');
            changes.push({
                place, label, part: image ? 'picture' : 'pictureDescription', before: result.before.description, after: result.after.description,
                ...(image && result.before.image ? { pictureBefore: { part: result.before.image.part } } : {}),
            });
        }
        input.signal?.throwIfAborted();
        await Promise.all([rm(stepInput, { force: true }), rm(stepOutput, { force: true })]);
        await writeFile(input.target, bytes, { mode: 0o600 });
        const finalEdition = readPptxPictureEdition(bytes, edition);
        if (finalEdition.previousPictureMayRemain) notices.add('previousPictureMayRemain');
        return { changes: mergePptxChanges([], changes), consequences: [], notices: [...notices], edition: finalEdition };
    } catch (error) {
        if (error instanceof PptxPictureError) throw new PluginError({ code: error.code });
        throw error;
    }
}
