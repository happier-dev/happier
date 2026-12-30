import type { ImageMarkV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { expect, it, vi } from 'vitest';

import { createComputerShareDisclosure, createVoicePictureMarks, executeComputerAnnotation } from './computerSharing.js';

it('discloses display exposure and submits the exact standalone target to its admission owner', async () => {
    const mount = new AbortController();
    const source = { machineId: 'other-machine', provider: 'cua', target: { kind: 'display', displayId: 'monitor-2' } } as const;
    const denied = { ok: false, errorCode: 'requester_not_allowed' } as const;
    const admit = vi.fn(async () => denied);
    const review = createComputerShareDisclosure({ source, access: 'see', processingDestination: 'Selected provider' }, mount.signal, admit);
    expect(review.disclosure).toMatchObject({ source, access: 'see', mayIncludeNotifications: true });
    expect(admit).not.toHaveBeenCalled();
    await expect(review.share()).resolves.toBe(denied);
    expect(admit).toHaveBeenCalledWith({ source, access: 'see', processingDestination: 'Selected provider' }, mount.signal);
    await expect(review.share()).resolves.toMatchObject({ errorCode: 'tool_cancelled' });
});

it('retirement before confirmation never opens the source', async () => {
    const mount = new AbortController();
    const source = { machineId: 'machine', provider: 'cua', target: { kind: 'window', displayId: 'monitor', windowId: 7, pid: 1 } } as const;
    const admit = vi.fn(async () => ({ ok: true as const }));
    const review = createComputerShareDisclosure({ source, access: 'use', processingDestination: 'Provider' }, mount.signal, admit);
    mount.abort();
    await expect(review.share()).resolves.toMatchObject({ errorCode: 'tool_cancelled' });
    expect(admit).not.toHaveBeenCalled();
});

it('refuses to update an unknown Voice mark and leaves both layers intact', () => {
    const marks = createVoicePictureMarks(new AbortController().signal);
    const picture = { id: 'held', image: { width: 640, height: 480, scale: 1 } };
    const mark = { id: 'person-mark', kind: 'arrow', color: 'blue', size: 'm', from: { x: 10, y: 10 }, to: { x: 30, y: 30 } } as const;
    marks.present(picture);
    marks.update(picture, 'person', [mark]);
    const held = marks.read();
    expect(executeComputerAnnotation(marks, { actionId: 'media.annotation.apply', input: {
        target: { kind: 'capture', captureRef: picture.id }, operations: [{ kind: 'mark.update', mark }],
    } })).toEqual({ status: 'unavailable', reason: 'annotation.targetUnavailable' });
    expect(marks.read()).toBe(held);
});

it('keeps both authors on one picture and retires late edits even when the next picture has the same size', () => {
    const selection = new AbortController();
    const marks = createVoicePictureMarks(selection.signal);
    const image = { width: 640, height: 480, scale: 1 };
    const makeMark = (id: string): ImageMarkV1 => ({ id, kind: 'text', at: { x: 25, y: 30 }, text: id, color: 'blue', size: 'm' });
    const first = { id: 'before-scroll', image };
    marks.present(first);
    expect(marks.update(first, 'person', [makeMark('question')])).toBe(true);
    expect(marks.update(first, 'voice', [makeMark('answer')])).toBe(true);
    expect(marks.read()).toMatchObject({ person: { marks: [{ id: 'question' }] }, voice: { marks: [{ id: 'answer' }] } });
    marks.present({ ...first });
    expect(marks.read()?.person.marks).toHaveLength(1);
    const next = { id: 'after-scroll', image };
    marks.present(next);
    expect(marks.update(first, 'voice', [makeMark('stale')])).toBe(false);
    expect(marks.read()).toMatchObject({ person: { marks: [] }, voice: { marks: [] } });
    selection.abort();
    expect(marks.read()).toBeNull();
    expect(marks.update(next, 'person', [makeMark('late-stroke')])).toBe(false);
});
