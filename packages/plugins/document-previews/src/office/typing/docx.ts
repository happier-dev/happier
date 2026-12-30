import type { DocxEditorRef } from '@betteroffice/docx-react';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { OfficeTypingAdapter } from '../viewer/adapter.js';
import { textSpan } from './textSpan.js';

type Editor = Pick<DocxEditorRef, 'readParagraphs' | 'validateEdits' | 'applyEdits'>;

export function docxTyping(editor: () => Editor): Pick<OfficeTypingAdapter, 'read' | 'edit' | 'following' | 'paragraphs'> {
    const accepted = () => editor().readParagraphs({ story: 'body', view: 'accepted' });
    return {
        async read(place, mode) {
            if (place.format !== 'docx') return { ok: false, reason: 'unsupported' };
            const result = await accepted();
            const paragraph = result.ok && result.paragraphs[place.paragraph];
            if (!result.ok || !paragraph) return { ok: false, reason: 'unsupported' };
            const { story, paraId, text } = paragraph;
            if (mode !== 'current') {
                const target = { kind: 'paragraph' as const, story, paraId };
                const validation = await editor().validateEdits({
                    expectVersion: result.version,
                    steps: [text
                        ? { op: 'replaceText', target, text: 'x', expect: { text } }
                        : { op: 'insertText', target, at: 'start', text: 'x', expect: { text } }],
                });
                if (!validation.ok) {
                    return { ok: false, reason: validation.failure.code === 'locked-target' ? 'locked' : 'unsupported' };
                }
            }
            return { ok: true, input: 'lines', typed: text, shown: text };
        },
        async edit(edit) {
            if (edit.kind !== 'replaceText' || edit.place.format !== 'docx') {
                throw new PluginError({ code: 'office_format_unsupported' });
            }
            const result = await accepted();
            if (!result.ok) throw new PluginError({ code: result.failure.code });
            const paragraph = result.paragraphs[edit.place.paragraph];
            if (!paragraph || (edit.match !== undefined && edit.match !== paragraph.text)) {
                throw new PluginError({ code: 'office_place_unavailable' });
            }
            if (paragraph.text === edit.text) return;
            const { story, paraId } = paragraph;
            const { start, end, removed, text } = textSpan(paragraph.text, edit.text);
            const target = { kind: 'range' as const, story, view: 'accepted' as const,
                start: { paraId, offset: start }, end: { paraId, offset: end } };
            const edited = await editor().applyEdits({
                expectVersion: result.version,
                steps: [start === end
                    ? { op: 'insertText', target, at: 'start', text, expect: { text: removed } }
                    : { op: 'replaceText', target, text, expect: { text: removed } }],
            });
            if (!edited.ok) throw new PluginError({ code: edited.failure.code });
        },
        async following() {
            return [];
        },
        async paragraphs() {
            const result = await accepted();
            if (!result.ok) throw new PluginError({ code: result.failure.code });
            return result.paragraphs.map(paragraph => paragraph.text);
        },
    };
}
