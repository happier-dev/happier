import { applyImageMarksOperations, hasBlur, NORMALIZED_IMAGE_SIZE_V1, resizeImageMark, type ImageMarksDocumentV1, type ImagePointV1, type ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { ComputerCaptureResponseV1Schema, computerTargetKeyV1, type ComputerCaptureGeometryV1 } from '@happier-dev/protocol/computer/v1';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MediaAnnotationActionRequestV1, MediaAnnotationReadResultV1, MediaAnnotationApplyResultV1 } from '@happier-dev/protocol/actions/mediaAnnotationAction';
import type {
    VoiceVisualComputerBinding,
    VoiceVisualComputerShare as ComputerShareProposal,
    VoiceVisualHeldPicture as HeldPicture,
    VoiceVisualRefusal,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

/** Admission and the installed selection belong to the attempt's existing target owner. */
export function createComputerShareDisclosure<Result>(
    proposal: ComputerShareProposal,
    signal: AbortSignal,
    admit: (proposal: ComputerShareProposal, signal: AbortSignal) => Promise<Result>,
) {
    let decided = false;
    return {
        disclosure: {
            ...proposal,
            mayIncludeNotifications: proposal.source.target.kind === 'display',
        },
        async share(): Promise<Result | VoiceVisualRefusal> {
            if (signal.aborted || decided) return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
            if (!proposal.processingDestination.trim()) {
                return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
            }
            decided = true;
            return admit(proposal, signal);
        },
    };
}

type PictureMarks = Readonly<{
    picture: HeldPicture;
    person: ImageMarksDocumentV1;
    voice: ImageMarksDocumentV1;
}>;

export function readComputerPictureConcealment(document: ImageMarksDocumentV1): 'blur' | 'crop' | null {
    if (hasBlur(document)) return 'blur';
    return document.crop ? 'crop' : null;
}

function sameRect(before: ImageRectV1 | undefined, after: ImageRectV1 | undefined): boolean {
    return before === after || (!!before && !!after && before.x === after.x && before.y === after.y
        && before.width === after.width && before.height === after.height);
}

function sameConcealment(before: ImageMarksDocumentV1, after: ImageMarksDocumentV1): boolean {
    if (before === after) return true;
    if (!sameRect(before.crop, after.crop)) return false;
    const beforeCovers = before.marks.filter(mark => mark.kind === 'blur');
    const afterCovers = after.marks.filter(mark => mark.kind === 'blur');
    return beforeCovers.length === afterCovers.length && beforeCovers.every((cover, index) => {
        const next = afterCovers[index]!;
        return cover.id === next.id && cover.size === next.size && sameRect(cover.rect, next.rect);
    });
}

/** A picture nobody has marked yet. */
export function unmarkedPicture<Picture extends HeldPicture>(picture: Picture): PictureMarks & { picture: Picture } {
    return { picture, person: { v: 1, image: picture.image, marks: [] }, voice: { v: 1, image: picture.image, marks: [] } };
}

/** Holds transient marks on the actual presented picture. Coordinates come from the viewer and provider codec. */
export function createVoicePictureMarks<Picture extends HeldPicture = HeldPicture>(selectionSignal: AbortSignal) {
    type Current = PictureMarks & { picture: Picture; drawing: { person: ImageMarksDocumentV1; lastCover?: symbol } };
    let shareCover = Symbol();
    let current: Current | null = null;
    /** What the person asked for or drew on, after a live picture took its place. */
    let earlierChosen: Current | null = null;
    // Done marks the boundary between the answers already on the picture and new Voice marks.
    let drawing: 'editing' | ReadonlySet<string> | null = null;
    const sentDrawings = new WeakSet<ImageMarksDocumentV1>();
    const isChosen = (held: Current) => !!held.picture.chosen || held.person.marks.length > 0 || !!held.person.crop;
    const listeners = new Set<() => void>();
    const publish = (next: Current | null) => {
        if (next === current) return;
        current = next;
        for (const listener of listeners) listener();
    };
    selectionSignal.addEventListener('abort', () => {
        earlierChosen = null;
        drawing = null;
        publish(null);
    }, { once: true });

    const readChosen = () => current && isChosen(current) ? current : earlierChosen;
    return {
        present(picture: Picture | null) {
            if (selectionSignal.aborted) return;
            if (picture && current?.picture.id === picture.id) {
                if (picture.chosen && !current.picture.chosen) publish({ ...current, picture });
                return;
            }
            if (!picture) earlierChosen = null;
            else if (current && isChosen(current)) earlierChosen = current;
            if (drawing !== 'editing') drawing = null;
            const held = picture && unmarkedPicture(picture);
            publish(held && { ...held, drawing: { person: held.person } });
        },
        read: () => current,
        readChosen,
        reviewChosen() {
            const held = readChosen();
            if (!held) return null;
            const coverAtReview = shareCover;
            return {
                held,
                // Undo can restore this drawing. A cover on a different picture withdraws its review.
                isCurrent: () => (coverAtReview === shareCover || held.drawing.lastCover === shareCover)
                    && sameConcealment(held.person, held.drawing.person),
            };
        },
        readEarlierAnnotation(captureRef: string) {
            const held = earlierChosen;
            if (held?.picture.id !== captureRef) return undefined;
            return {
                held,
                replaceVoiceMarks(marks: ImageMarksDocumentV1['marks']) {
                    if (held.voice.marks !== marks) earlierChosen = { ...held, voice: { ...held.voice, marks } };
                },
            };
        },
        setPersonDrawing(editing: boolean) {
            if (editing) drawing = 'editing';
            else if (drawing === 'editing') drawing = current && new Set(current.voice.marks.map(mark => mark.id));
        },
        didSendDrawing(document: ImageMarksDocumentV1) { sentDrawings.add(document); },
        shouldReusePicture(mode: Parameters<VoiceVisualComputerBinding['marks']['shouldReusePicture']>[0]): boolean {
            if (!current) return false;
            if (readComputerPictureConcealment(current.person)) return true;
            if (mode === 'explicit') return false;
            if (current.person.marks.length && (mode === 'reconnect' || drawing === 'editing' || !sentDrawings.has(current.person))) return true;
            const marksAtDone = drawing === 'editing' ? null : drawing;
            return !!marksAtDone && current.voice.marks.some(mark => !marksAtDone.has(mark.id));
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        update(picture: Picture, author: 'person' | 'voice', marks: ImageMarksDocumentV1['marks']): boolean {
            if (current?.picture.id !== picture.id) return false;
            if (current[author].marks !== marks) {
                const document = { ...current[author], marks };
                if (author === 'person') {
                    current.drawing.person = document;
                    if (hasBlur(document) && !sameConcealment(current.person, document)) {
                        shareCover = Symbol();
                        current.drawing.lastCover = shareCover;
                    }
                }
                publish({ ...current, [author]: document });
            }
            return true;
        },
    };
}

export function executeComputerAnnotation(
    marks: Pick<ReturnType<typeof createVoicePictureMarks>, 'update'> & Readonly<{
        read(): PictureMarks | null;
        /** What Voice drew on the picture before this one, while the person still sees it. */
        readEarlier?(): PictureMarks | null;
        /** Undo and reset can edit the Voice layer of the prior chosen capture. */
        readEarlierAnnotation?: ReturnType<typeof createVoicePictureMarks>['readEarlierAnnotation'];
    }> | undefined, request: MediaAnnotationActionRequestV1,
): MediaAnnotationReadResultV1 | MediaAnnotationApplyResultV1 {
    const unavailable = { status: 'unavailable', reason: 'annotation.targetUnavailable' } as const;
    if (!marks || request.input.target.kind !== 'capture') return unavailable;
    const current = marks.read();
    const matchesCapture = current?.picture.id === request.input.target.captureRef;
    if (request.actionId === 'media.annotation.read') {
        if (!current || !matchesCapture || readComputerPictureConcealment(current.person)) return unavailable;
        const image = { ...NORMALIZED_IMAGE_SIZE_V1, scale: 1 };
        return { document: { v: 1, image, marks: current.person.marks.map(mark => resizeImageMark(mark, current.picture.image, image)) },
            image, hasBlur: hasBlur(current.person) };
    }
    if (!current) return unavailable;
    const earlierChosen = matchesCapture ? undefined : marks.readEarlierAnnotation?.(request.input.target.captureRef);
    const addressed = matchesCapture ? current : earlierChosen?.held;
    if (!addressed) return unavailable;
    const replaceVoiceMarks = (picture: HeldPicture, next: ImageMarksDocumentV1['marks']) => {
        if (!earlierChosen) return marks.update(picture, 'voice', next);
        earlierChosen.replaceVoiceMarks(next);
        return true;
    };
    if (request.input.reset) {
        return replaceVoiceMarks(addressed.picture, []) ? { status: 'reverted' } : unavailable;
    }
    const operations = request.input.operations!;
    // Removing Voice marks needs no coordinates. Other edits still belong to the capture Voice saw.
    if (!matchesCapture && (operations.length === 0 || !operations.every(operation =>
        operation.kind === 'mark.remove' || operation.kind === 'reset'))) return unavailable;
    // Voice counts in thousandths of the picture, here as in its clicks.
    const { image } = addressed.picture;
    const earlier = matchesCapture ? marks.readEarlier?.() : null;
    // An edit to existing marks continues the earlier drawing. A new drawing starts on the clean picture.
    const continues = earlier && operations.some(operation =>
        operation.kind === 'mark.update' || operation.kind === 'mark.remove' || operation.kind === 'mark.reorder');
    const picture = continues && operations.every(operation => operation.kind === 'mark.remove' || operation.kind === 'mark.reorder')
        ? earlier.picture : addressed.picture;
    const drawn = continues ? {
        ...earlier.voice, image: picture.image,
        marks: picture === earlier.picture ? earlier.voice.marks
            : earlier.voice.marks.map(mark => resizeImageMark(mark, earlier.picture.image, image)),
    } : addressed.voice;
    let next = drawn;
    for (const operation of operations) {
        const id = operation.kind === 'mark.update' ? operation.mark.id
            : operation.kind === 'mark.remove' || operation.kind === 'mark.reorder' ? operation.id : undefined;
        // An Undo addressed to the earlier drawing may have already removed this mark.
        if (matchesCapture && id !== undefined && !next.marks.some(mark => mark.id === id)) return unavailable;
        next = applyImageMarksOperations(next, ['mark' in operation
            ? { ...operation, mark: resizeImageMark(operation.mark, NORMALIZED_IMAGE_SIZE_V1, picture.image) } : operation]);
    }
    if (next.crop) return unavailable;
    if (next !== drawn && JSON.stringify(next.marks) !== JSON.stringify(drawn.marks)
        && !replaceVoiceMarks(picture, next.marks)) return unavailable;
    return { status: 'replaced' };
}

export function recordComputerPicturePoint(
    binding: VoiceVisualComputerBinding, pictureKey: string, point: ImagePointV1, makeMarkId: () => string,
): boolean {
    const current = binding.marks.read();
    if (!current || current.picture.id !== pictureKey || binding.signal.aborted) return false;
    const { width, height } = current.picture.image;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > width || point.y < 0 || point.y > height) return false;
    return binding.marks.update(current.picture, 'person', [...current.person.marks,
        { id: makeMarkId(), kind: 'step', color: 'blue', size: 'm', at: point }]);
}

export function computerCaptureReceipt(captureId: string, geometry: ComputerCaptureGeometryV1) {
    return { status: 'captured', captureId, geometry,
        target: { kind: 'capture' as const, captureRef: captureId } };
}

/** Install ephemeral pixels in the mounted viewer and return only the picture address and geometry. */
export function presentComputerCapture(
    selection: VoiceVisualComputerBinding, answer: ActionExecuteResult, chosen = true,
): ActionExecuteResult {
    if (!answer.ok) return answer;
    if (selection.signal.aborted) return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
    if (ActionApprovalRequestCreatedResultSchema.safeParse(answer.result).success) return answer;
    const capture = ComputerCaptureResponseV1Schema.safeParse(answer.result);
    if (capture.success && capture.data.status !== 'captured') return answer;
    if (!capture.success || !('frame' in capture.data) || capture.data.sourceId !== selection.sourceId
        || capture.data.provider !== selection.source.provider
        || computerTargetKeyV1(capture.data.target) !== computerTargetKeyV1(selection.source.target)) {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    }
    const { frame, captureId, geometry } = capture.data;
    selection.marks.present({ id: captureId, geometry, image: { width: geometry.captureWidth, height: geometry.captureHeight, scale: 1 },
        uri: `data:${frame.mimeType};base64,${frame.base64}`, ...(chosen ? { chosen: true } : {}) });
    return { ...answer, result: computerCaptureReceipt(captureId, geometry) };
}
