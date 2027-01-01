import type { PptxAsyncEditorApi } from '@betteroffice/pptx-react';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { OfficePlace } from '../address.js';
import type { OfficeTypingAdapter } from '../viewer/adapter.js';
import { textSpan } from './textSpan.js';

type Editor = Pick<PptxAsyncEditorApi, 'readContent' | 'validateEdits' | 'applyEdits'> & {
    handleAsync(): Promise<Pick<Awaited<ReturnType<PptxAsyncEditorApi['handleAsync']>>, 'insertParagraphBreak'>>;
};
type Read = Extract<Awaited<ReturnType<Editor['readContent']>>, { ok: true }>;
type Story = Read['stories'][number];
type Shape = Read['slides'][number]['shapes'][number];
type Place = Extract<OfficePlace, { format: 'pptx' }>;

export function isInheritedPptxShape(shapeId?: string) {
    return shapeId?.startsWith('layout:') || shapeId?.startsWith('master:');
}

function findStory(content: Read, place: Place): Story | undefined {
    const slideId = content.slides[place.slide]?.id;
    if (!slideId || !place.shapeId) return;
    const stories = content.stories.filter(story => story.slideId === slideId && story.shapeId === place.shapeId);
    return stories.length === 1 ? stories[0] : undefined;
}

function spanTarget({ slideId, shapeId, storyId }: Story, start: number, end: number) {
    return { kind: 'range' as const, slideId, shapeId, storyId, start, end };
}

function* shapesIn(shapes: readonly Shape[]): Generator<Shape> {
    for (const shape of shapes) {
        yield shape;
        yield* shapesIn(shape.children);
    }
}

export function pptxTyping(editor: () => Editor): Required<Pick<OfficeTypingAdapter, 'read' | 'edit' | 'following' | 'relocate'>> {
    return {
        async read(place, mode) {
            if (place.format !== 'pptx') return { ok: false, reason: 'unsupported' };
            if (isInheritedPptxShape(place.shapeId)) return { ok: false, reason: 'layout' };
            const result = await editor().readContent({});
            const story = result.ok && findStory(result, place);
            if (!result.ok || !story || !story.paragraphs.length) return { ok: false, reason: 'unsupported' };
            if (mode !== 'current') {
                const validation = await editor().validateEdits({
                    expectVersion: result.version,
                    steps: story.paragraphs.map(({ start, end }) => {
                        const target = spanTarget(story, start, end);
                        return start === end
                            ? { op: 'insertText', target, at: 'start', text: 'x', expect: { text: '' } }
                            : { op: 'replaceText', target, text: 'x', expect: { text: story.text.slice(start, end) } };
                    }),
                });
                if (!validation.ok) return { ok: false, reason: 'unsupported' };
            }
            const slide = result.slides[place.slide];
            const shape = mode === 'current' ? undefined : [...shapesIn(slide.shapes)].find(item => item.id === story.shapeId);
            const slideShape = slide.sourcePartPath && shape && shape.sourceId > 0
                ? { part: slide.sourcePartPath, sourceId: shape.sourceId } : undefined;
            return { ok: true, input: 'lines', typed: story.text, shown: story.text, slideShape };
        },
        async relocate(place, base) {
            if (place.format !== 'pptx' || !base.slideShape) return null;
            const result = await editor().readContent({});
            if (!result.ok) return null;
            const { part, sourceId } = base.slideShape;
            const slides = result.slides.filter(slide => slide.sourcePartPath === part);
            if (slides.length !== 1) return null;
            const [slide] = slides;
            const shapes = [...shapesIn(slide.shapes)].filter(shape => shape.sourceId === sourceId);
            return shapes.length === 1 ? { ...place, slide: result.slides.indexOf(slide), shapeId: shapes[0].id } : null;
        },
        async edit(edit) {
            if (edit.kind !== 'replaceText' || edit.place.format !== 'pptx') {
                throw new PluginError({ code: 'office_format_unsupported' });
            }
            if (isInheritedPptxShape(edit.place.shapeId)) throw new PluginError({ code: 'layout' });
            const result = await editor().readContent({});
            if (!result.ok) throw new PluginError({ code: result.failure.code });
            const story = findStory(result, edit.place);
            if (!story || (edit.match !== undefined && edit.match !== story.text)) {
                throw new PluginError({ code: 'office_place_unavailable' });
            }
            if (story.text === edit.text) return;
            if (!story.paragraphs.length) throw new PluginError({ code: 'office_place_unavailable' });
            const change = textSpan(story.text, edit.text);
            const first = story.paragraphs.findIndex(part => change.start <= part.end);
            const last = story.paragraphs.findIndex(part => change.end <= part.end);
            const paragraph = story.paragraphs[first];
            if (change.start === change.end && change.text === '\n' && paragraph?.editable
                && !paragraph.fields.some(field => field.start < change.start && change.start < field.end)) {
                const handle = await editor().handleAsync();
                await handle.insertParagraphBreak(story.storyId, change.start);
                return;
            }
            // Guarded text replacements preserve the existing paragraph separators.
            const replacements = change.text.split('\n');
            const hardBreaks = last - first;
            if (first < 0 || last < 0 || replacements.length !== hardBreaks + 1) {
                throw new PluginError({ code: 'office_place_unavailable' });
            }
            const steps: Parameters<Editor['applyEdits']>[0]['steps'][number][] = [];
            for (let index = first; index <= last; index++) {
                const part = story.paragraphs[index];
                const start = index === first ? change.start : part.start;
                const end = index === last ? change.end : part.end;
                const text = replacements[index - first];
                const removed = story.text.slice(start, end);
                if (text === removed) continue;
                const target = spanTarget(story, start, end);
                steps.push(start === end
                    ? { op: 'insertText', target, at: 'start', text, expect: { text: removed } }
                    : { op: 'replaceText', target, text, expect: { text: removed } });
            }
            const edited = await editor().applyEdits({ expectVersion: result.version, steps });
            if (!edited.ok) throw new PluginError({ code: edited.failure.code });
        },
        async following() {
            return [];
        },
    };
}
